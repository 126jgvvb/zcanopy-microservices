import { Injectable, Logger, OnModuleDestroy, OnModuleInit, Inject } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, MoreThan } from 'typeorm';
import type { ClientGrpc } from '@nestjs/microservices';
import { randomUUID } from 'crypto';
import Redis from 'ioredis';
import { firstValueFrom, timeout } from 'rxjs';
import { MatchAlertEntity } from './entity/match-alert.entity';
import { UserSessionEntity } from '../activity/entity/user-session.entity';
import { SessionService, type SearchIntent } from '../activity/session.service';
import { MatchingService } from '../matching/matching.service';
import { RecommendationSettingsService } from '../matching/settings.service';
import type { Preference } from '../matching/domain/types';

function identityKey(customerId: string | null, deviceId: string | null): string {
  if (customerId) return `customer:${customerId}`;
  return `device:${deviceId || 'anonymous'}`;
}

function preferenceFromIntent(intent: SearchIntent, session: UserSessionEntity): Preference {
  const area = (intent.subCounty || intent.area || session.area || '').trim();
  const district = (intent.district || session.city || '').trim();
  const listingKind = intent.listingKind === 'sale' || session.templateKey === 'land_buyer' ? 'sale' : 'rent';
  return {
    listingType: listingKind,
    currency: 'UGX',
    propertyTypes: intent.propertyType ? [intent.propertyType] : undefined,
    budgetMin: intent.minPrice && intent.minPrice > 0 ? intent.minPrice : undefined,
    budgetMax: intent.maxPrice && intent.maxPrice > 0 ? intent.maxPrice : undefined,
    location:
      area || district
        ? { radiusKm: intent.radiusKm && intent.radiusKm > 0 ? intent.radiusKm : 3, areas: area ? [area] : undefined, district: district || undefined }
        : undefined,
    query: intent.query || undefined,
    deviceId: session.deviceId,
    customerId: session.customerId || undefined,
  };
}

/**
 * Turns dropped-off demand into scored property alerts for the customer.
 *
 * Two triggers:
 *  - a session that searched and viewed but never booked (the drop-off sweep)
 *  - a freshly published listing that fits an outstanding demand (near real time)
 *
 * Everything is queued into `match_alerts` and dispatched by the same worker, so
 * the scoring pass never runs inside a user request and a crash between "decide"
 * and "send" cannot lose or duplicate an alert.
 */
@Injectable()
export class MatchAlertService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(MatchAlertService.name);
  private redis: Redis | null = null;

  constructor(
    @InjectRepository(MatchAlertEntity)
    private readonly alertRepo: Repository<MatchAlertEntity>,
    @InjectRepository(UserSessionEntity)
    private readonly sessionRepo: Repository<UserSessionEntity>,
    private readonly sessions: SessionService,
    private readonly matching: MatchingService,
    private readonly settings: RecommendationSettingsService,
    @Inject('CUSTOMER_CLIENT') private readonly customerClient: ClientGrpc,
  ) {}

  async onModuleInit(): Promise<void> {
    this.redis = new Redis({
      host: process.env.REDIS_HOST || 'localhost',
      port: Number(process.env.REDIS_PORT) || 6379,
      password: process.env.REDIS_PASSWORD || undefined,
      db: Number(process.env.REDIS_DB) || 0,
      connectTimeout: 10_000,
      retryStrategy: (times) => Math.min(times * 500, 5000),
      maxRetriesPerRequest: 5,
    });
    this.redis.on('error', (err: Error) => this.logger.warn(`Redis error: ${err.message}`));
  }

  async onModuleDestroy(): Promise<void> {
    if (this.redis) await this.redis.quit().catch(() => undefined);
  }

  /**
   * Manual admin trigger: score and deliver match alerts for one identity right
   * now, ignoring the drop-off wait and cooldowns, and report what happened per
   * property and per channel. Used by the dashboard's "Send recommendations"
   * action, which doubles as the way to prove the pipeline actually reaches a
   * device instead of failing silently.
   */
  async triggerForIdentity(dto: {
    customerId?: string | null;
    deviceId?: string | null;
    limit?: number;
    minScore?: number;
    dryRun?: boolean;
    ignoreCooldown?: boolean;
  }): Promise<{
    identityKey: string;
    evaluated: number;
    sent: number;
    skipped: number;
    message: string;
    items: Array<{ propertyId: string; title: string; score: number; status: string; detail: string }>;
  }> {
    const settings = await this.settings.getSettings();
    const { alerts } = settings;
    const customerId = String(dto.customerId ?? '').trim() || null;
    const deviceId = String(dto.deviceId ?? '').trim() || null;
    if (!customerId && !deviceId) throw new Error('customerId or deviceId is required');

    const key = identityKey(customerId, deviceId);

    // Surface the two silent killers of a manual send as explicit outcomes
    // instead of a bare "evaluated 0": the engine switch and an empty pool.
    if (settings.enabled === false) {
      return {
        identityKey: key,
        evaluated: 0,
        sent: 0,
        skipped: 0,
        message: 'Recommendation engine is disabled in Algorithm Settings',
        items: [
          {
            propertyId: '-',
            title: 'Engine disabled',
            score: 0,
            status: 'engine-disabled',
            detail: 'The enabled switch bypasses all personalized ranking, so no property can ever be scored. Turn it on in Algorithm Settings.',
          },
        ],
      };
    }

    const limit = Math.max(1, Math.min(10, Number(dto.limit) || alerts.matchLimitPerAlert));
    // gRPC delivers an unset minScore as undefined; ''/NaN must not collapse to
    // 0 either, or the configured alerts.matchMinScore floor is silently disabled.
    const rawMinScore = dto.minScore == null || (dto.minScore as unknown) === '' ? NaN : Number(dto.minScore);
    const minScore = Number.isFinite(rawMinScore) ? Math.max(0, Math.min(100, rawMinScore)) : alerts.matchMinScore;

    const session = await this.sessions
      .resolveSession({ deviceId, customerId })
      .catch(() => null);
    const intent = session ? this.sessions.readIntent(session) : {};
    const safeSession = session ?? ({ id: '', deviceId, customerId, templateKey: '', city: '', area: '', intentJson: '' } as UserSessionEntity);
    const excludeIds = await this.sessions
      .getTouchedPropertyIds({ deviceId, customerId, withinDays: alerts.dedupeDays })
      .catch(() => [] as string[]);

    const result = await this.matching.recommendEntities(preferenceFromIntent(intent, safeSession), {
      deviceId,
      customerId,
      templateKey: session?.templateKey ?? null,
      minScore,
      limit: limit + excludeIds.length,
      personalize: true,
    });

    const fresh = result.results.filter((item) => !excludeIds.includes(item.entity.id)).slice(0, limit);
    const alreadySeen = result.results.filter((item) => excludeIds.includes(item.entity.id)).slice(0, limit);
    const items: Array<{ propertyId: string; title: string; score: number; status: string; detail: string }> = [];
    let sent = 0;
    let skipped = 0;

    for (const item of fresh) {
      const alert = this.alertRepo.create({
        id: randomUUID(),
        identityKey: key,
        customerId,
        deviceId,
        sessionId: safeSession.id ?? '',
        propertyId: item.entity.id,
        propertyTitle: item.entity.title,
        imageUrl: firstImage(item.entity.imageUrl),
        areaLabel: item.entity.subCounty || item.entity.location || item.entity.district || '',
        score: item.score,
        reasonText: item.reasons?.[0]?.text || '',
        intentSummary: describeIntent(intent, safeSession),
        status: 'pending',
        nextAttemptAt: new Date(),
      });

      if (dto.dryRun) {
        items.push({
          propertyId: alert.propertyId,
          title: alert.propertyTitle,
          score: alert.score,
          status: 'would-send',
          detail: `min score ${minScore}`,
        });
        continue;
      }

      await this.alertRepo.save(alert);
      const delivered = await this.deliver(alert).catch((err: Error) => ({
        success: false,
        message: err.message,
        channels: {},
      }));
      await this.alertRepo.update(
        { id: alert.id },
        {
          status: delivered.success ? 'sent' : 'failed',
          dispatchedAt: delivered.success ? new Date() : null,
          lastError: delivered.success ? '' : delivered.message,
          channelResultsJson: JSON.stringify(delivered.channels ?? {}),
        },
      );
      if (delivered.success) sent += 1;
      else skipped += 1;
      items.push({
        propertyId: alert.propertyId,
        title: alert.propertyTitle,
        score: alert.score,
        status: delivered.success ? 'sent' : 'failed',
        detail: `${delivered.message} · ${JSON.stringify(delivered.channels ?? {})}`,
      });
    }

    for (const item of alreadySeen) {
      items.push({
        propertyId: item.entity.id,
        title: item.entity.title,
        score: item.score,
        status: 'already-seen',
        detail: `viewed or alerted in the last ${alerts.dedupeDays}d — hidden until it ages out`,
      });
    }

    const pageStats = result.page;
    const funnel = `pool ${pageStats.candidates} · passed filters ${pageStats.passedHardFilters} · at/above score ${minScore}: ${pageStats.passedThreshold} · fresh ${fresh.length}`;
    const sessionNote = session ? '' : ' · no stored session for this identity, scored cold-start';

    if (!fresh.length) {
      // "evaluated 0" is useless without the stage that emptied it; name the one
      // that did, in the order the pipeline lost listings.
      const cause =
        pageStats.candidates === 0
          ? 'candidate pool is empty: nothing is available + on the landing page (or the saved-search area/type matches no listing)'
          : pageStats.passedHardFilters === 0
            ? 'every candidate failed a hard filter (budget/location/type from the saved search or behavior profile)'
            : pageStats.passedThreshold === 0
              ? 'no listing scored at or above the minimum match score'
              : 'everything above the floor was already seen or alerted (dedupe window)';
      items.unshift({ propertyId: '-', title: 'Nothing to send', score: 0, status: 'no-matches', detail: cause });
    }

    this.logger.log(
      `Manual match alerts for ${key}: ${funnel} sent=${sent} failed=${skipped}${dto.dryRun ? ' (dry run)' : ''}`,
    );
    return { identityKey: key, evaluated: pageStats.passedThreshold, sent, skipped, message: `${funnel}${sessionNote}`, items };
  }

  async listAlerts(opts: {
    identityKey?: string | null;
    page?: number;
    limit?: number;
  }): Promise<{ alerts: MatchAlertEntity[]; total: number; page: number; limit: number }> {
    const page = Math.max(1, Number(opts.page) || 1);
    const limit = Math.max(1, Math.min(100, Number(opts.limit) || 20));
    const qb = this.alertRepo.createQueryBuilder('alert').orderBy('alert.createdAt', 'DESC');
    if (opts.identityKey) qb.andWhere('alert.identityKey = :identityKey', { identityKey: opts.identityKey });
    const [alerts, total] = await qb.skip((page - 1) * limit).take(limit).getManyAndCount();
    return { alerts, total, page, limit };
  }

  /** Queue alerts for visitors who stopped before booking. */
  async enqueueForDroppedSessions(): Promise<{
    enqueued: number;
    scanned: number;
    skipped: Record<string, number>;
    errors: string[];
  }> {
    const { alerts } = await this.settings.getSettings();
    if (!alerts.customerMatchesEnabled) {
      return { enqueued: 0, scanned: 0, skipped: { 'disabled-by-setting': 0 }, errors: [] };
    }

    const sessions = await this.sessions.listAbandonedDemand({
      minIdleMinutes: alerts.dropOffAfterMinutes,
      maxAgeHours: alerts.demandMaxAgeHours,
      limit: 60,
    });

    let enqueued = 0;
    const skipped: Record<string, number> = {};
    const errors: string[] = [];

    for (const session of sessions) {
      try {
        const outcome = await this.enqueueForSession(session);
        enqueued += outcome.queued;
        if (!outcome.queued) skipped[outcome.reason] = (skipped[outcome.reason] ?? 0) + 1;
      } catch (err) {
        const message = (err as Error).message;
        skipped['error'] = (skipped['error'] ?? 0) + 1;
        if (errors.length < 3) errors.push(message);
        this.logger.warn(`Drop-off alert failed session=${session.id}: ${message}`);
      }
    }

    if (enqueued || Object.keys(skipped).length) {
      this.logger.log(
        `Match alert scan: sessions=${sessions.length} queued=${enqueued} skipped=${JSON.stringify(skipped)}`,
      );
    }
    return { enqueued, scanned: sessions.length, skipped, errors };
  }

  private async enqueueForSession(
    session: UserSessionEntity,
  ): Promise<{ queued: number; reason: string }> {
    const { alerts } = await this.settings.getSettings();
    const customerId = session.customerId || null;
    const deviceId = session.deviceId || null;

    if (!customerId && !alerts.includeAnonymousDevices) return { queued: 0, reason: 'anonymous-excluded' };

    const key = identityKey(customerId, deviceId);
    const throttle = await this.throttleReason(key, alerts.alertCooldownMinutes, alerts.maxAlertsPerCustomerPerDay);
    if (throttle) return { queued: 0, reason: throttle };

    const intent = this.sessions.readIntent(session);
    const excludeIds = await this.sessions.getTouchedPropertyIds({
      deviceId,
      customerId,
      withinDays: alerts.dedupeDays,
    });
    excludeIds.push(...(await this.recentlyAlertedPropertyIds(key, alerts.dedupeDays)));

    const pref = preferenceFromIntent(intent, session);
    const result = await this.matching.recommendEntities(pref, {
      deviceId,
      customerId,
      templateKey: session.templateKey || null,
      minScore: alerts.matchMinScore,
      limit: alerts.matchLimitPerAlert + excludeIds.length,
      personalize: true,
    });

    const fresh = result.results.filter((item) => !excludeIds.includes(item.entity.id)).slice(0, alerts.matchLimitPerAlert);
    if (!fresh.length) {
      // Distinguishes "nothing clears the score floor" from "everything was
      // already shown to this visitor" — the two reasons people conclude the
      // pipeline is broken when it is behaving correctly.
      return result.results.length === 0
        ? { queued: 0, reason: `no-match-above-${alerts.matchMinScore}` }
        : { queued: 0, reason: 'all-already-seen-or-alerted' };
    }

    const rows = fresh.map((item) =>
      this.alertRepo.create({
        id: randomUUID(),
        identityKey: key,
        customerId,
        deviceId,
        sessionId: session.id,
        searchId: 0,
        propertyId: item.entity.id,
        propertyTitle: item.entity.title,
        imageUrl: firstImage(item.entity.imageUrl),
        areaLabel: item.entity.subCounty || item.entity.location || item.entity.district || '',
        score: item.score,
        reasonText: item.reasons?.[0]?.text || '',
        intentSummary: describeIntent(intent, session),
        status: 'pending',
        nextAttemptAt: new Date(),
      }),
    );

    await this.alertRepo.save(rows);
    return { queued: rows.length, reason: 'queued' };
  }

  /**
   * A new listing went live: score it against outstanding demand and queue an
   * alert for each visitor it genuinely fits. Replaces the old crude
   * substring/price comparison that never reached a device.
   */
  async enqueueForNewSupply(propertyId: string): Promise<number> {
    const { alerts } = await this.settings.getSettings();
    if (!alerts.customerMatchesEnabled) return 0;

    const since = new Date(Date.now() - alerts.demandMaxAgeHours * 3_600_000);
    const sessions = await this.sessionRepo.find({
      where: { converted: false, lastSeenAt: MoreThan(since) },
      order: { lastSeenAt: 'DESC' },
      take: 200,
    });

    let enqueued = 0;
    for (const session of sessions) {
      if (!session.customerId && !alerts.includeAnonymousDevices) continue;
      if (!session.searchCount) continue;
      try {
        enqueued += await this.enqueueSupplyForSession(session, propertyId);
      } catch (err) {
        this.logger.warn(`Supply alert failed session=${session.id}: ${(err as Error).message}`);
      }
    }

    if (enqueued) this.logger.log(`Queued ${enqueued} new-supply match alerts for property=${propertyId}`);
    return enqueued;
  }

  private async enqueueSupplyForSession(session: UserSessionEntity, propertyId: string): Promise<number> {
    const { alerts } = await this.settings.getSettings();
    const customerId = session.customerId || null;
    const deviceId = session.deviceId || null;
    const key = identityKey(customerId, deviceId);
    if (await this.throttleReason(key, alerts.alertCooldownMinutes, alerts.maxAlertsPerCustomerPerDay)) return 0;

    const touched = await this.sessions.getTouchedPropertyIds({ deviceId, customerId, withinDays: alerts.dedupeDays });
    if (touched.includes(propertyId)) return 0;
    if ((await this.recentlyAlertedPropertyIds(key, alerts.dedupeDays)).includes(propertyId)) return 0;

    const result = await this.matching.recommendEntities(preferenceFromIntent(this.sessions.readIntent(session), session), {
      deviceId,
      customerId,
      templateKey: session.templateKey || null,
      minScore: alerts.matchMinScore,
      limit: 12,
      personalize: false,
    });

    const hit = result.results.find((item) => item.entity.id === propertyId);
    if (!hit) return 0;

    await this.alertRepo.save(
      this.alertRepo.create({
        id: randomUUID(),
        identityKey: key,
        customerId,
        deviceId,
        sessionId: session.id,
        propertyId: hit.entity.id,
        propertyTitle: hit.entity.title,
        imageUrl: firstImage(hit.entity.imageUrl),
        areaLabel: hit.entity.subCounty || hit.entity.location || hit.entity.district || '',
        score: hit.score,
        reasonText: hit.reasons?.[0]?.text || 'Just listed near you',
        intentSummary: describeIntent(this.sessions.readIntent(session), session),
        status: 'pending',
        nextAttemptAt: new Date(),
      }),
    );
    return 1;
  }

  /** Cooldown + daily cap, both derived from the alert ledger itself. */
  /** Returns the reason an identity is being held back, or null to proceed. */
  private async throttleReason(
    key: string,
    cooldownMinutes: number,
    dailyCap: number,
  ): Promise<string | null> {
    const since = new Date(Date.now() - cooldownMinutes * 60_000);
    const recent = await this.alertRepo.count({ where: { identityKey: key, createdAt: MoreThan(since), status: 'sent' } });
    if (recent > 0) return `cooldown-${cooldownMinutes}min`;

    const dayStart = new Date(Date.now() - 86_400_000);
    const today = await this.alertRepo.count({ where: { identityKey: key, createdAt: MoreThan(dayStart) } });
    if (today >= dailyCap) return `daily-cap-${dailyCap}`;
    return null;
  }

  /** Distinct failure reasons from the ledger, for the pipeline summary. */
  async failureSample(limit = 5): Promise<Array<{ status: string; error: string; count: number }>> {
    const table = this.alertRepo.metadata.tableName;
    try {
      const rows = await this.alertRepo.query(
        // Every camelCase column must be quoted or Postgres folds it to
        // lowercase and the lookup fails.
        `SELECT "status" AS status, "lastError" AS "lastError", COUNT(*)::int AS count
           FROM "${table}"
          WHERE "lastError" <> '' AND "createdAt" > NOW() - INTERVAL '7 days'
          GROUP BY "status", "lastError"
          ORDER BY count DESC
          LIMIT $1`,
        [limit],
      );
      return rows.map((row: { status: string; lastError: string; count: string }) => ({
        status: row.status,
        error: row.lastError || '(no reason recorded)',
        count: Number(row.count ?? 0),
      }));
    } catch {
      return [];
    }
  }

  private async recentlyAlertedPropertyIds(key: string, withinDays: number): Promise<string[]> {
    const since = new Date(Date.now() - withinDays * 86_400_000);
    const rows = await this.alertRepo.find({
      where: { identityKey: key, createdAt: MoreThan(since) },
      select: { propertyId: true },
      take: 200,
    });
    return rows.map((row) => row.propertyId);
  }

  /**
   * Claims a batch with FOR UPDATE SKIP LOCKED so several replicas can drain
   * the same queue without sending an alert twice.
   */
  async dispatchPending(limit = 25): Promise<{ sent: number; failed: number }> {
    const table = this.alertRepo.metadata.tableName;
    let claimed: Array<Record<string, unknown>> = [];

    try {
      claimed = await this.alertRepo.query(
        `WITH picked AS (
           SELECT id FROM "${table}"
           WHERE status = 'pending' AND "nextAttemptAt" <= NOW()
           ORDER BY "nextAttemptAt" ASC
           LIMIT $1
           FOR UPDATE SKIP LOCKED
         )
         UPDATE "${table}" a
         SET status = 'processing', "attemptCount" = a."attemptCount" + 1
         FROM picked p WHERE a.id = p.id
         RETURNING a.*`,
        [Math.max(1, Math.min(100, limit))],
      );
    } catch (err) {
      this.logger.warn(`Match alert claim failed: ${(err as Error).message}`);
      return { sent: 0, failed: 0 };
    }

    let sent = 0;
    let failed = 0;

    for (const raw of claimed) {
      const alert = raw as unknown as MatchAlertEntity;
      try {
        const result = await this.deliver(alert);
        await this.alertRepo.update(
          { id: alert.id },
          {
            status: result.success ? 'sent' : 'failed',
            dispatchedAt: result.success ? new Date() : null,
            lastError: result.success ? '' : result.message,
            channelResultsJson: JSON.stringify(result.channels ?? {}),
            nextAttemptAt: new Date(Date.now() + backoffMinutes(Number(alert.attemptCount ?? 1)) * 60_000),
          },
        );
        result.success ? (sent += 1) : (failed += 1);
      } catch (err) {
        failed += 1;
        await this.alertRepo
          .update(
            { id: alert.id },
            {
              status: Number(alert.attemptCount ?? 0) >= 4 ? 'failed' : 'pending',
              lastError: (err as Error).message,
              nextAttemptAt: new Date(Date.now() + backoffMinutes(Number(alert.attemptCount ?? 1)) * 60_000),
            },
          )
          .catch(() => undefined);
      }
    }

    if (sent || failed) this.logger.log(`Match alerts dispatched sent=${sent} failed=${failed}`);
    return { sent, failed };
  }

  /**
   * One RPC into the customer service, which fans out to inbox + push itself.
   * `success` there means "at least one channel landed", so a push outage never
   * causes a duplicate inbox row on retry.
   */
  private async deliver(alert: MatchAlertEntity): Promise<{ success: boolean; message: string; channels: Record<string, unknown> }> {
    const customerService = this.customerClient.getService<any>('CustomerService');
    const response: any = await firstValueFrom(
      customerService
        .DeliverMatchAlert({
          requestId: alert.id,
          customerId: alert.customerId || '',
          deviceId: alert.deviceId || '',
          title: 'Still looking? These fit your search',
          body: buildBody(alert),
          type: 'property_match',
          dataJson: JSON.stringify({
            propertyId: alert.propertyId,
            score: alert.score,
            reason: alert.reasonText,
            imageUrl: alert.imageUrl,
            sessionId: alert.sessionId,
            alertId: alert.id,
            deepLink: `zcanopy://property/${alert.propertyId}`,
          }),
          imageUrl: alert.imageUrl,
          propertyId: alert.propertyId,
          badge: 1,
        })
        .pipe(timeout(8000)),
    );

    let channels: Record<string, unknown> = { inbox: response?.inbox ?? false, push: response?.push ?? false };
    if (response?.channelsJson) {
      try {
        const parsed = JSON.parse(response.channelsJson) as unknown;
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) channels = parsed as Record<string, unknown>;
      } catch {
        /* keep the coarse flags */
      }
    }

    return {
      success: Boolean(response?.success),
      message: response?.message || 'delivered',
      channels,
    };
  }
}

function buildBody(alert: MatchAlertEntity): string {
  const where = alert.areaLabel ? ` in ${alert.areaLabel}` : '';
  const intent = alert.intentSummary ? ` for ${alert.intentSummary}` : '';
  return `${alert.propertyTitle}${where} matches what you were looking for${intent}.`;
}

function describeIntent(intent: SearchIntent, session: UserSessionEntity): string {
  const parts: string[] = [];
  if (intent.propertyType) parts.push(intent.propertyType.toLowerCase());
  const area = intent.subCounty || intent.area || session.area;
  if (area) parts.push(`near ${area}`);
  if (intent.maxPrice) parts.push(`under ${Math.round(intent.maxPrice / 1000)}k`);
  return parts.join(', ');
}

function firstImage(images: string[] | null | undefined): string {
  const list = Array.isArray(images) ? images : [];
  return list.find((item) => typeof item === 'string' && item.trim().length > 0) || '';
}

function backoffMinutes(attempt: number): number {
  return Math.min(360, 15 * 2 ** Math.max(0, attempt - 1));
}
