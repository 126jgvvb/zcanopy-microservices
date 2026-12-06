import { Injectable, Logger, OnModuleDestroy, OnModuleInit, Inject } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import type { ClientGrpc } from '@nestjs/microservices';
import Redis from 'ioredis';
import { firstValueFrom, timeout } from 'rxjs';
import { randomUUID } from 'crypto';
import { DemandGapEntity } from './entity/demand-gap.entity';
import { OpportunityAlertEntity } from './entity/opportunity-alert.entity';
import { PropertyEntity } from '../entity/property.entity';
import { CustomerRatingEntity } from '../entity/customer-rating.entity';
import { DemandGapService } from './demand-gap.service';
import { RecommendationSettingsService } from '../matching/settings.service';
import { normalizeToken, typeSimilarity } from '../matching/scoring/type-similarity';
import { runChannels } from './channel-runner';

interface BrokerCandidate {
  brokerCode: string;
  brandName: string;
  listings: number;
  avgPrice: number;
  typeSimilarity: number;
  priceFit: number;
  rating: number | null;
  fitScore: number;
}

/**
 * Keys that must never appear in a demand payload: brokers are told that demand
 * exists, never who was looking for it.
 */
const FORBIDDEN_PAYLOAD_KEYS = [
  'customerid',
  'customername',
  'customerphone',
  'customeremail',
  'deviceid',
  'sessionid',
  'phone',
  'email',
  'msisdn',
  'name',
  'firstname',
  'lastname',
  'searchid',
  'query',
];

export function assertNoPii(value: unknown, path = 'payload'): void {
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertNoPii(item, `${path}[${index}]`));
    return;
  }
  if (!value || typeof value !== 'object') return;
  for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
    const normalized = key.toLowerCase();
    if (FORBIDDEN_PAYLOAD_KEYS.some((blocked) => normalized === blocked || normalized.endsWith(`_${blocked}`))) {
      throw new Error(`${path}.${key} would disclose searcher identity`);
    }
    assertNoPii(nested, `${path}.${key}`);
  }
}

/**
 * Broker-facing side of unmet demand. When an area's searches keep returning
 * weak results, the brokers who already operate there and could serve that
 * demand are told — in aggregate, anonymously.
 */
@Injectable()
export class OpportunityAlertService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(OpportunityAlertService.name);
  private redis: Redis | null = null;

  constructor(
    @InjectRepository(DemandGapEntity)
    private readonly gapRepo: Repository<DemandGapEntity>,
    @InjectRepository(OpportunityAlertEntity)
    private readonly alertRepo: Repository<OpportunityAlertEntity>,
    @InjectRepository(PropertyEntity)
    private readonly propertyRepo: Repository<PropertyEntity>,
    @InjectRepository(CustomerRatingEntity)
    private readonly ratingRepo: Repository<CustomerRatingEntity>,
    private readonly gaps: DemandGapService,
    private readonly settings: RecommendationSettingsService,
    @Inject('BROKER_CLIENT') private readonly brokerClient: ClientGrpc,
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

  async dispatchDueGaps(opts: { limit?: number } = {}): Promise<{ gaps: number; alerts: number; sent: number; failed: number }> {
    const { alerts: cfg } = await this.settings.getSettings();
    if (!cfg.demandAlertsEnabled) return { gaps: 0, alerts: 0, sent: 0, failed: 0 };

    const due = await this.gaps.listAlertable({ limit: opts.limit ?? 5, cooldownDays: cfg.brokerCooldownDays });
    let created = 0;
    let sent = 0;
    let failed = 0;

    for (const gap of due) {
      try {
        const candidates = await this.findBrokers(gap, cfg);
        const rows: OpportunityAlertEntity[] = [];

        for (const candidate of candidates) {
          const payload = this.buildPayload(gap, candidate, cfg.gapWindowDays);
          rows.push(
            this.alertRepo.create({
              id: randomUUID(),
              demandGapId: Number(gap.id),
              brokerCode: candidate.brokerCode,
              brokerName: candidate.brandName,
              severity: gap.severity,
              areaLabel: gap.areaLabel || gap.district,
              propertyType: gap.propertyType,
              listingKind: gap.listingKind,
              demandCount: gap.deviceCount || gap.searchCount,
              matchingInventoryCount: candidate.listings,
              fitScore: candidate.fitScore,
              brokerRating: candidate.rating ?? 0,
              payloadJson: JSON.stringify(payload),
              status: cfg.dryRun ? 'skipped' : 'pending',
              nextAttemptAt: new Date(),
            }),
          );
        }

        // The unique (demandGapId, brokerCode) index makes a re-run a no-op.
        const saved = await this.alertRepo
          .createQueryBuilder()
          .insert()
          .into(OpportunityAlertEntity)
          .values(rows)
          .orIgnore()
          .execute();
        created += Number(saved.identifiers?.length ?? 0);

        // A dry run must not consume the gap's cooldown, or the real pass after
        // it would stay silent.
        if (!cfg.dryRun) {
          gap.alertedAt = new Date();
          gap.alertCount += 1;
          gap.notifiedBrokerCount = candidates.length;
          gap.status = 'alerted';
          await this.gapRepo.save(gap);
        } else {
          this.logger.log(`Dry run: gap ${gap.areaKey} would alert ${candidates.length} broker(s)`);
        }
      } catch (err) {
        this.logger.error(`Demand gap ${gap.areaKey} failed: ${(err as Error).message}`);
      }
    }

    const dispatch = await this.dispatchPending(cfg.dryRun ? 0 : 30);
    sent = dispatch.sent;
    failed = dispatch.failed;

    if (created || sent || failed) {
      this.logger.log(`Opportunity alerts gaps=${due.length} queued=${created} sent=${sent} failed=${failed}${cfg.dryRun ? ' (dry run)' : ''}`);
    }
    return { gaps: due.length, alerts: created, sent, failed };
  }

  private buildPayload(gap: DemandGapEntity, candidate: BrokerCandidate, windowDays: number): Record<string, unknown> {
    const payload = {
      severity: gap.severity,
      opportunity: {
        area: gap.areaLabel || gap.district || gap.city || 'your area',
        subCounty: gap.subCounty || '',
        district: gap.district || '',
        listingKind: gap.listingKind,
        propertyType: gap.propertyType || 'any category',
        priceBand: { min: gap.minPrice || null, max: gap.maxPrice || null },
      },
      demand: {
        searches: gap.searchCount,
        distinctSearchers: gap.deviceCount,
        sessions: gap.sessionCount,
        windowDays,
        lastSeenAt: new Date(gap.lastSeenAt).toISOString(),
      },
      results: {
        bestScore: gap.bestScore,
        medianScore: gap.medianScore,
        weakRatio: gap.weakRatio,
      },
      yourFit: {
        categorySimilarity: Math.round(candidate.typeSimilarity * 100) / 100,
        priceBandMatch: Math.round(candidate.priceFit * 100) / 100,
        avgRating: candidate.rating == null ? null : Math.round(candidate.rating * 10) / 10,
        activeListings: candidate.listings,
      },
    };
    // Guard rail: fail loudly rather than leak a searcher to a broker.
    assertNoPii(payload);
    return payload;
  }

  /**
   * Brokers who already list in the gap's area and whose inventory actually
   * matches the wanted category, price band and quality.
   */
  private async findBrokers(
    gap: DemandGapEntity,
    cfg: {
      minTypeSimilarity: number;
      priceTolerancePct: number;
      minBrokerRating: number;
      minBrokerProperties: number;
      maxBrokersPerGap: number;
    },
  ): Promise<BrokerCandidate[]> {
    const area = normalizeToken(gap.subCounty || gap.areaLabel || gap.district);
    const district = normalizeToken(gap.district);
    if (!area && !district) return [];

    const table = this.propertyRepo.metadata.tableName;
    const summary = await this.propertyRepo.query(
      `SELECT p."brokersUniqueCode" AS code,
              MAX(p."brokerBrandName") AS brand,
              COUNT(*)::int AS listings,
              AVG(p.price)::float AS "avgPrice"
         FROM "${table}" p
        WHERE p."isAvailable" = true
          AND p."showOnLandingPage" = true
          AND p."brokersUniqueCode" <> ''
          AND (lower(COALESCE(p."subCounty", '')) = $1 OR lower(COALESCE(p."location", '')) = $1 OR lower(COALESCE(p."district", '')) = $2)
        GROUP BY p."brokersUniqueCode"
       HAVING COUNT(*) >= $3
        ORDER BY listings DESC
        LIMIT 60`,
      [area, district, Math.max(1, cfg.minBrokerProperties)],
    );

    if (!summary.length) return [];

    const codes = summary.map((row: { code: string }) => row.code);
    const inventory = await this.propertyRepo.find({
      where: { brokersUniqueCode: In(codes), isAvailable: true, showOnLandingPage: true },
      select: { id: true, brokersUniqueCode: true, propertyType: true, price: true },
      take: 600,
    });

    const ratings = await this.ratingRepo.find({
      where: { propertyId: In(inventory.map((item) => item.id)) },
    });
    const ratingByProperty = new Map(ratings.map((row) => [row.propertyId, row]));

    const byBroker = new Map<string, PropertyEntity[]>();
    for (const listing of inventory) {
      const list = byBroker.get(listing.brokersUniqueCode) ?? [];
      list.push(listing);
      byBroker.set(listing.brokersUniqueCode, list);
    }

    const candidates: BrokerCandidate[] = [];
    for (const row of summary as Array<{ code: string; brand: string; listings: number; avgPrice: number }>) {
      const listings = byBroker.get(row.code) ?? [];
      if (!listings.length) continue;

      const typeSim = gap.propertyType
        ? Math.max(...listings.map((listing) => typeSimilarity(gap.propertyType, listing.propertyType)))
        : 0.7;
      if (typeSim < cfg.minTypeSimilarity) continue;

      const priceFit = computePriceFit(row.avgPrice, gap, cfg.priceTolerancePct);
      if (priceFit <= 0) continue;

      const rated = listings
        .map((listing) => ratingByProperty.get(listing.id))
        .filter((rating): rating is CustomerRatingEntity => Boolean(rating && Number(rating.reviewCount) > 0));
      const rating = rated.length
        ? rated.reduce((sum, item) => sum + Number(item.averageRating), 0) / rated.length
        : null;
      // Unrated inventory is not disqualifying — rating data is sparse.
      if (rating != null && rated.length >= 2 && rating < cfg.minBrokerRating) continue;

      const fitScore = Math.round((0.45 * typeSim + 0.35 * priceFit + 0.2 * (rating == null ? 0.6 : rating / 5)) * 100) / 100;
      candidates.push({
        brokerCode: row.code,
        brandName: row.brand || row.code,
        listings: Number(row.listings),
        avgPrice: Number(row.avgPrice) || 0,
        typeSimilarity: typeSim,
        priceFit,
        rating,
        fitScore,
      });
    }

    return candidates.sort((a, b) => b.fitScore - a.fitScore).slice(0, cfg.maxBrokersPerGap);
  }

  /** Claims queued broker alerts across replicas. */
  async dispatchPending(limit: number): Promise<{ sent: number; failed: number }> {
    if (limit <= 0) return { sent: 0, failed: 0 };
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
        [Math.max(1, Math.min(50, limit))],
      );
    } catch (err) {
      this.logger.warn(`Opportunity alert claim failed: ${(err as Error).message}`);
      return { sent: 0, failed: 0 };
    }

    let sent = 0;
    let failed = 0;

    for (const raw of claimed) {
      const row = raw as unknown as OpportunityAlertEntity;
      try {
        // Broker lookup is its own isolated step: an outage in the broker
        // service should still let the push leg run (it only needs the code).
        const contact = await this.resolveBroker(row.brokerCode);
        const channels = await this.deliver(row, contact);
        const delivered = channels.push || channels.email;
        await this.alertRepo.update(
          { id: row.id },
          {
            status: delivered ? 'sent' : 'failed',
            brokerEmail: contact.email,
            brokerName: contact.name || row.brokerName,
            dispatchedAt: new Date(),
            channelResultsJson: JSON.stringify(channels.outcomes),
            lastError: delivered
              ? ''
              : Object.values(channels.outcomes)
                  .map((outcome) => outcome.detail)
                  .filter(Boolean)
                  .join('; ') || 'no reachable channel',
          },
        ).catch((err: Error) => this.logger.warn(`Alert ledger update failed for ${row.id}: ${err.message}`));
        delivered ? (sent += 1) : (failed += 1);
      } catch (err) {
        failed += 1;
        await this.alertRepo
          .update(
            { id: row.id },
            {
              status: Number(row.attemptCount ?? 0) >= 4 ? 'failed' : 'pending',
              lastError: (err as Error).message,
              nextAttemptAt: new Date(Date.now() + 30 * 60_000 * Math.max(1, Number(row.attemptCount ?? 1))),
            },
          )
          .catch(() => undefined);
      }
    }

    return { sent, failed };
  }

  private async resolveBroker(brokerCode: string): Promise<{ email: string; name: string; notificationsEnabled: boolean }> {
    try {
      const brokerService = this.brokerClient.getService<any>('BrokerService');
      const response: any = await firstValueFrom(
        brokerService.GetBrokerByCode({ brokerCode }).pipe(timeout(4000)),
      );
      const broker = response?.broker ?? response ?? {};
      return {
        email: String(broker.email || ''),
        name: String(broker.brandName || broker.name || broker.fullName || ''),
        notificationsEnabled: broker.bookingNotificationsEnabled !== false,
      };
    } catch (err) {
      this.logger.warn(`Broker lookup failed for ${brokerCode}: ${(err as Error).message}`);
      return { email: '', name: '', notificationsEnabled: true };
    }
  }

  private async brokerTokens(brokerCode: string): Promise<string[]> {
    try {
      const brokerService = this.brokerClient.getService<any>('BrokerService');
      const response: any = await firstValueFrom(
        brokerService.GetBrokerFcmTokens({ brokerCode }).pipe(timeout(4000)),
      );
      return Array.isArray(response?.tokens) ? response.tokens.map(String) : [];
    } catch (err) {
      this.logger.warn(`Broker token lookup failed for ${brokerCode}: ${(err as Error).message}`);
      return [];
    }
  }

  /**
   * Broker fan-out: push + email, plus the `opportunity_alerts` row that is the
   * broker app's demand list. Each leg is independent — no broker should lose
   * their email because their handset had no registered token, and vice versa.
   */
  private async deliver(
    row: OpportunityAlertEntity,
    contact: { email: string; name: string; notificationsEnabled: boolean },
  ): Promise<{ inbox: boolean; push: boolean; email: boolean; outcomes: Record<string, { ok: boolean; detail?: string }> }> {
    const payload = safeParse(row.payloadJson);
    const demand = (payload.demand as Record<string, unknown>) || {};
    const opportunity = (payload.opportunity as Record<string, unknown>) || {};
    const severity = row.severity === 'hard' ? 'no good match yet' : 'weak matches';

    const title = row.severity === 'hard' ? 'Unmet demand near you' : 'Demand you could serve';
    const body =
      `${Number(demand.distinctSearchers ?? 0)} seekers looked for ${String(opportunity.propertyType ?? 'properties')}` +
` ${String(opportunity.listingKind ?? 'rent') === 'sale' ? 'to buy' : 'to rent'} in ${String(opportunity.area ?? 'your area')}` +
` in the last ${String(demand.windowDays ?? 7)} days — results were ${severity}. Your listings fit this demand.`;

    const data = {
      type: 'demand_opportunity',
      alertId: row.id,
      severity: row.severity,
      area: String(opportunity.area ?? ''),
      propertyType: String(opportunity.propertyType ?? ''),
      searches: String(demand.searches ?? '0'),
    };

    const report = await runChannels(this.logger, `demand-alert ${row.id} broker=${row.brokerCode}`, {
      push: async () => {
        if (!contact.notificationsEnabled) return { success: false, message: 'broker disabled booking/push alerts' };
        if (!this.redis) return { success: false, message: 'publisher unavailable' };
        // Resolving tokens is part of this channel only — failing it must not
        // take the email down with it.
        const tokens = await this.brokerTokens(row.brokerCode);
        if (!tokens.length) return { success: false, message: 'no active broker tokens' };
        await this.redis.publish(
          'send_broker_fcm_notification',
          JSON.stringify({ brokerCode: row.brokerCode, title, body, data, tokens }),
        );
        return { success: true, message: `push queued for ${tokens.length} device(s)` };
      },

      email: async () => {
        if (!contact.email) return { success: false, message: 'broker has no email on file' };
        if (!this.redis) return { success: false, message: 'publisher unavailable' };
        await this.redis.publish(
          'send_broker_demand_email',
          JSON.stringify({
            brokerCode: row.brokerCode,
            email: contact.email,
            username: contact.name,
            subject: title,
            payload,
          }),
        );
        return { success: true, message: `email queued to ${contact.email}` };
      },
    });

    const push = Boolean(report.outcomes.push?.ok);
    const email = Boolean(report.outcomes.email?.ok);

    return {
      // The alert row itself is the broker-app list entry and is written
      // regardless of the outbound channels.
      inbox: true,
      push,
      email,
      outcomes: report.outcomes,
    };
  }

  /**
   * Manual admin trigger. Either re-runs the whole alertable gap queue, or — when
   * a broker code is given — evaluates that broker against the current gaps and
   * sends only where their inventory genuinely fits. Returns per-broker outcomes
   * so the dashboard can show what actually went out instead of a bare "queued".
   */
  async trigger(opts: { brokerCode?: string; gapId?: number; dryRun?: boolean; limit?: number }): Promise<{
    gaps: number;
    alerts: number;
    sent: number;
    failed: number;
    items: Array<{ brokerCode: string; area: string; propertyType: string; severity: string; fitScore: number; status: string; detail: string }>;
  }> {
    const { alerts: cfg } = await this.settings.getSettings();
    const brokerCode = String(opts.brokerCode ?? '').trim();
    const items: Array<{ brokerCode: string; area: string; propertyType: string; severity: string; fitScore: number; status: string; detail: string }> = [];

    const gaps = opts.gapId
      ? [await this.gapRepo.findOne({ where: { id: Number(opts.gapId) } })].filter(Boolean) as DemandGapEntity[]
      : await this.gaps.listAlertable({ limit: opts.limit ?? 5, cooldownDays: brokerCode ? 0 : cfg.brokerCooldownDays });

    let alertCount = 0;
    let sent = 0;
    let failed = 0;

    for (const gap of gaps) {
      // findBrokers only needs the fit thresholds; the send cooldown is applied
      // when gaps are selected, and a named-broker send bypasses it there.
      const candidates = await this.findBrokers(gap, cfg);
      const targets = brokerCode ? candidates.filter((c) => c.brokerCode === brokerCode) : candidates;

      if (brokerCode && !targets.length) {
        items.push({
          brokerCode,
          area: gap.areaLabel || gap.district,
          propertyType: gap.propertyType,
          severity: gap.severity,
          fitScore: 0,
          status: 'not-eligible',
          detail: `no available ${gap.propertyType || 'matching'} inventory in ${gap.areaLabel || gap.district || 'that area'} at the required fit`,
        });
        continue;
      }

      for (const candidate of targets) {
        const payload = this.buildPayload(gap, candidate, cfg.gapWindowDays);
        const row = this.alertRepo.create({
          id: randomUUID(),
          demandGapId: Number(gap.id),
          brokerCode: candidate.brokerCode,
          brokerName: candidate.brandName,
          severity: gap.severity,
          areaLabel: gap.areaLabel || gap.district,
          propertyType: gap.propertyType,
          listingKind: gap.listingKind,
          demandCount: gap.deviceCount || gap.searchCount,
          matchingInventoryCount: candidate.listings,
          fitScore: candidate.fitScore,
          brokerRating: candidate.rating ?? 0,
          payloadJson: JSON.stringify(payload),
          status: opts.dryRun ? 'skipped' : 'pending',
          lastError: opts.dryRun ? 'dry run' : '',
          nextAttemptAt: new Date(),
        });

        if (opts.dryRun) {
          items.push({
            brokerCode: candidate.brokerCode,
            area: row.areaLabel,
            propertyType: row.propertyType,
            severity: row.severity,
            fitScore: candidate.fitScore,
            status: 'would-send',
            detail: `${candidate.listings} listing(s) in area, ${gap.deviceCount} distinct seekers`,
          });
          continue;
        }

        try {
          const saved = await this.alertRepo
            .createQueryBuilder()
            .insert()
            .into(OpportunityAlertEntity)
            .values(row)
            .orIgnore()
            .execute();
          alertCount += Number(saved.identifiers?.length ?? 0);
          items.push({
            brokerCode: candidate.brokerCode,
            area: row.areaLabel,
            propertyType: row.propertyType,
            severity: row.severity,
            fitScore: candidate.fitScore,
            status: 'queued',
            detail: 'queued for dispatch',
          });
        } catch (err) {
          failed += 1;
          items.push({
            brokerCode: candidate.brokerCode,
            area: row.areaLabel,
            propertyType: row.propertyType,
            severity: row.severity,
            fitScore: candidate.fitScore,
            status: 'failed',
            detail: (err as Error).message,
          });
        }
      }

      if (!opts.dryRun && targets.length) {
        gap.alertedAt = new Date();
        gap.alertCount += 1;
        gap.notifiedBrokerCount = targets.length;
        gap.status = 'alerted';
        await this.gapRepo.save(gap).catch((err: Error) => this.logger.warn(`Gap ledger update failed: ${err.message}`));
      }
    }

    if (!opts.dryRun && alertCount) {
      const dispatched = await this.dispatchPending(Math.max(25, alertCount));
      sent = dispatched.sent;
      failed += dispatched.failed;
    }

    this.logger.log(
      `Manual demand alerts broker=${brokerCode || 'all'} gaps=${gaps.length} queued=${alertCount} sent=${sent} failed=${failed}${opts.dryRun ? ' (dry run)' : ''}`,
    );
    return { gaps: gaps.length, alerts: alertCount, sent, failed, items };
  }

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

  /** Broker-facing list: every demand signal this broker was told about. */
  async listForBroker(brokerCode: string, limit = 20): Promise<OpportunityAlertEntity[]> {
    if (!brokerCode) return [];
    return this.alertRepo.find({
      where: { brokerCode },
      order: { createdAt: 'DESC' },
      take: Math.max(1, Math.min(50, limit)),
    });
  }

  async listAll(opts: { page?: number; limit?: number; brokerCode?: string }): Promise<{ alerts: OpportunityAlertEntity[]; total: number; page: number; limit: number }> {
    const page = Math.max(1, Number(opts.page) || 1);
    const limit = Math.max(1, Math.min(100, Number(opts.limit) || 20));
    const qb = this.alertRepo.createQueryBuilder('alert').orderBy('alert.createdAt', 'DESC');
    if (opts.brokerCode) qb.andWhere('alert.brokerCode = :brokerCode', { brokerCode: opts.brokerCode });
    const [alerts, total] = await qb.skip((page - 1) * limit).take(limit).getManyAndCount();
    return { alerts, total, page, limit };
  }
}

function computePriceFit(avgPrice: number, gap: DemandGapEntity, tolerancePct: number): number {
  if (!gap.minPrice && !gap.maxPrice) return 0.7;
  const tolerance = 1 + Math.max(0, tolerancePct) / 100;
  const low = gap.minPrice > 0 ? gap.minPrice / tolerance : 0;
  const high = gap.maxPrice > 0 ? gap.maxPrice * tolerance : Number.MAX_SAFE_INTEGER;
  if (!avgPrice) return 0.5;
  if (avgPrice >= low && avgPrice <= high) return 1;
  const distance = avgPrice < low ? low - avgPrice : avgPrice - high;
  const span = Math.max(1, (high === Number.MAX_SAFE_INTEGER ? low || 1 : high - low) || (low || 1));
  return Math.max(0, 1 - distance / span);
}

function safeParse(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}
