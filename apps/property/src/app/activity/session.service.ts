import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { LessThan, IsNull, MoreThan, Repository } from 'typeorm';
import { FunnelEventEntity } from './entity/funnel-event.entity';
import { FUNNEL_STAGES, FUNNEL_STAGE_RANK, UserSessionEntity } from './entity/user-session.entity';

export interface FunnelEventInput {
  stage: string;
  propertyId?: string | null;
  searchId?: number | string | null;
  score?: number | null;
  rank?: number | null;
  metadata?: Record<string, unknown> | null;
}

export interface RecordEventsDto {
  deviceId?: string | null;
  customerId?: string | null;
  city?: string | null;
  area?: string | null;
  templateKey?: string | null;
  intent?: Record<string, unknown> | null;
  events: FunnelEventInput[];
}

export interface SearchIntent {
  query?: string;
  propertyType?: string;
  listingKind?: string;
  minPrice?: number;
  maxPrice?: number;
  area?: string;
  subCounty?: string;
  district?: string;
  radiusKm?: number;
}

const STAGE_COUNTERS: Record<string, keyof UserSessionEntity> = {
  search: 'searchCount',
  result_click: 'clickCount',
  details_view: 'viewCount',
  favorite: 'viewCount',
  contact: 'contactCount',
};

const MAX_EVENTS_PER_REQUEST = 50;

function clean(value: unknown): string {
  return String(value ?? '').trim();
}

function intOrNull(value: unknown): number | null {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.trunc(parsed) : null;
}

function floatOrNull(value: unknown): number | null {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

@Injectable()
export class SessionService {
  private readonly logger = new Logger(SessionService.name);

  constructor(
    @InjectRepository(UserSessionEntity)
    private readonly sessionRepo: Repository<UserSessionEntity>,
    @InjectRepository(FunnelEventEntity)
    private readonly eventRepo: Repository<FunnelEventEntity>,
  ) {}

  private get idleMs(): number {
    const minutes = Number(process.env.SESSION_IDLE_MINUTES ?? 30);
    return Math.max(1, Math.min(240, Number.isFinite(minutes) ? minutes : 30)) * 60_000;
  }

  /**
   * Finds the visitor's currently open session or starts a new one. A session
   * is a run of activity with less than `SESSION_IDLE_MINUTES` between events,
   * which lets anonymous browsing be stitched into one funnel without the
   * client having to own a session id.
   */
  async resolveSession(dto: {
    deviceId?: string | null;
    customerId?: string | null;
    city?: string | null;
    area?: string | null;
    templateKey?: string | null;
  }): Promise<UserSessionEntity> {
    const deviceId = clean(dto.deviceId) || null;
    const customerId = clean(dto.customerId) || null;
    const cutoff = new Date(Date.now() - this.idleMs);

    const qb = this.sessionRepo
      .createQueryBuilder('session')
      .where('session.lastSeenAt > :cutoff', { cutoff })
      .orderBy('session.lastSeenAt', 'DESC')
      .take(1);

    if (deviceId && customerId) {
      qb.andWhere('(session.deviceId = :deviceId OR session.customerId = :customerId)', { deviceId, customerId });
    } else if (deviceId) {
      qb.andWhere('session.deviceId = :deviceId', { deviceId });
    } else if (customerId) {
      qb.andWhere('session.customerId = :customerId', { customerId });
    } else {
      qb.andWhere('1 = 0');
    }

    const existing = await qb.getOne();
    if (existing) {
      let changed = false;
      if (customerId && !existing.customerId) {
        existing.customerId = customerId;
        changed = true;
      }
      if (deviceId && !existing.deviceId) {
        existing.deviceId = deviceId;
        changed = true;
      }
      if (clean(dto.templateKey) && dto.templateKey !== existing.templateKey) {
        existing.templateKey = clean(dto.templateKey);
        changed = true;
      }
      if (clean(dto.city) && !existing.city) {
        existing.city = clean(dto.city);
        changed = true;
      }
      if (clean(dto.area) && !existing.area) {
        existing.area = clean(dto.area);
        changed = true;
      }
      return changed ? this.sessionRepo.save(existing) : existing;
    }

    const created = await this.sessionRepo.save(
      this.sessionRepo.create({
        deviceId,
        customerId,
        templateKey: clean(dto.templateKey),
        city: clean(dto.city),
        area: clean(dto.area),
        stageReached: 'session_start',
        startedAt: new Date(),
        lastSeenAt: new Date(),
      }),
    );
    await this.append(created.id, dto, [{ stage: 'session_start' }]).catch(() => undefined);
    return created;
  }

  private async append(
    sessionId: string,
    dto: { deviceId?: string | null; customerId?: string | null },
    events: readonly FunnelEventInput[],
  ): Promise<number> {
    if (!events.length) return 0;
    const deviceId = clean(dto.deviceId) || null;
    const customerId = clean(dto.customerId) || null;
    const rows = events.map((event) =>
      this.eventRepo.create({
        sessionId,
        deviceId,
        customerId,
        stage: event.stage,
        propertyId: clean(event.propertyId) || null,
        searchId: intOrNull(event.searchId),
        score: floatOrNull(event.score),
        rank: intOrNull(event.rank),
        metadataJson: event.metadata ? JSON.stringify(event.metadata) : '',
      }),
    );
    await this.eventRepo.save(rows, { chunk: 25 });
    return rows.length;
  }

  /**
   * Batch entry point used by the mobile app. Returns the session id and the
   * number of events persisted. Never throws for bad payloads — unknown stages
   * are dropped so a newer client cannot poison an older server.
   */
  async recordEvents(dto: RecordEventsDto): Promise<{ sessionId: string; recorded: number; stageReached: string }> {
    const requested = (Array.isArray(dto.events) ? dto.events : [])
      .filter((event) => event && Object.prototype.hasOwnProperty.call(FUNNEL_STAGE_RANK, clean(event.stage)))
      .slice(0, MAX_EVENTS_PER_REQUEST);

    const session = await this.resolveSession(dto);
    if (!requested.length) {
      return { sessionId: session.id, recorded: 0, stageReached: session.stageReached };
    }

    const recorded = await this.append(session.id, dto, requested);

    let highest = FUNNEL_STAGE_RANK[session.stageReached] ?? -1;
    for (const event of requested) {
      highest = Math.max(highest, FUNNEL_STAGE_RANK[event.stage] ?? -1);
      const counter = STAGE_COUNTERS[event.stage];
      if (counter) {
        const bucket = counter as 'searchCount' | 'clickCount' | 'viewCount' | 'contactCount';
        session[bucket] = Number(session[bucket] ?? 0) + 1;
      }
    }

    session.stageReached = FUNNEL_STAGES[highest] ?? session.stageReached;
    session.lastSeenAt = new Date();
    session.endedAt = null;
    if (dto.intent && Object.keys(dto.intent).length) {
      session.intentJson = JSON.stringify(dto.intent);
      const intent = dto.intent as SearchIntent;
      if (clean(intent.area) || clean(intent.subCounty)) session.area = clean(intent.subCounty) || clean(intent.area);
      if (clean(intent.district)) session.city = clean(intent.district);
    }
    await this.sessionRepo.save(session);

    return { sessionId: session.id, recorded, stageReached: session.stageReached };
  }

  /**
   * Records an event only if the same session has not already logged the same
   * stage for the same listing inside `windowMinutes`. Used by the view hook,
   * which today fires twice per details open (once from the mobile
   * `/activity/viewed` call and once from the details gRPC read).
   */
  async recordOnce(dto: {
    deviceId?: string | null;
    customerId?: string | null;
    city?: string | null;
    area?: string | null;
    templateKey?: string | null;
    intent?: Record<string, unknown> | null;
    event: FunnelEventInput;
    windowMinutes?: number;
  }): Promise<{ sessionId: string; recorded: boolean }> {
    const session = await this.resolveSession(dto);
    const windowMs = Math.max(1, dto.windowMinutes ?? 5) * 60_000;
    const propertyId = clean(dto.event.propertyId) || null;

    const dupQb = this.eventRepo
      .createQueryBuilder('event')
      .where('event.sessionId = :sessionId', { sessionId: session.id })
      .andWhere('event.stage = :stage', { stage: dto.event.stage })
      .andWhere('event.createdAt > :since', { since: new Date(Date.now() - windowMs) });
    if (propertyId) {
      dupQb.andWhere('event.propertyId = :propertyId', { propertyId });
    } else {
      dupQb.andWhere('event.propertyId IS NULL');
    }

    if (await dupQb.getOne()) {
      await this.sessionRepo.update({ id: session.id }, { lastSeenAt: new Date() });
      return { sessionId: session.id, recorded: false };
    }

    const result = await this.recordEvents({ ...dto, events: [dto.event] });
    return { sessionId: result.sessionId, recorded: result.recorded > 0 };
  }

  /** Convenience single-event path used by server-side hooks (search, view, booking). */
  async record(dto: {
    deviceId?: string | null;
    customerId?: string | null;
    city?: string | null;
    area?: string | null;
    templateKey?: string | null;
    intent?: Record<string, unknown> | null;
    event: FunnelEventInput;
  }): Promise<{ sessionId: string } | null> {
    try {
      const result = await this.recordEvents({
        deviceId: dto.deviceId,
        customerId: dto.customerId,
        city: dto.city,
        area: dto.area,
        templateKey: dto.templateKey,
        intent: dto.intent,
        events: [dto.event],
      });
      return { sessionId: result.sessionId };
    } catch (err) {
      // Tracking must never break the request that triggered it.
      this.logger.warn(`Funnel tracking failed stage=${dto.event?.stage}: ${(err as Error).message}`);
      return null;
    }
  }

  async markConverted(dto: {
    deviceId?: string | null;
    customerId?: string | null;
    propertyId?: string | null;
  }): Promise<{ sessionId?: string }> {
    const session = await this.resolveSession(dto);
    const existing = await this.eventRepo.findOne({
      where: {
        sessionId: session.id,
        stage: 'booking_completed',
        propertyId: clean(dto.propertyId) || undefined,
      },
      select: { id: true },
    });
    if (existing) return { sessionId: session.id };

    await this.recordEvents({
      deviceId: dto.deviceId,
      customerId: dto.customerId,
      events: [{ stage: 'booking_completed', propertyId: clean(dto.propertyId) || null }],
    });
    await this.sessionRepo.update({ id: session.id }, { converted: true, bookingPropertyId: clean(dto.propertyId) || null });
    return { sessionId: session.id };
  }

  /** Stitches an anonymous session onto the account once the visitor signs in. */
  async linkDevice(deviceId: string, customerId: string): Promise<number> {
    const device = clean(deviceId);
    const customer = clean(customerId);
    if (!device || !customer) return 0;
    const result = await this.sessionRepo
      .createQueryBuilder()
      .update(UserSessionEntity)
      .set({ customerId: customer })
      .where('deviceId = :device', { device })
      .andWhere('customerId IS NULL')
      .execute();
    await this.eventRepo
      .createQueryBuilder()
      .update(FunnelEventEntity)
      .set({ customerId: customer })
      .where('deviceId = :device', { device })
      .andWhere('customerId IS NULL')
      .execute();
    return Number(result.affected ?? 0);
  }

  readIntent(session: UserSessionEntity): SearchIntent {
    if (!session.intentJson) return {};
    try {
      const parsed = JSON.parse(session.intentJson) as unknown;
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as SearchIntent) : {};
    } catch {
      return {};
    }
  }

  /**
   * Sessions that stopped after showing real interest (searched and clicked or
   * viewed a listing) but never booked. These are the people to send matched
   * properties to.
   */
  async listAbandonedDemand(opts: {
    minIdleMinutes: number;
    maxAgeHours: number;
    limit: number;
  }): Promise<UserSessionEntity[]> {
    const now = Date.now();
    const idleBefore = new Date(now - Math.max(1, opts.minIdleMinutes) * 60_000);
    const since = new Date(now - Math.max(1, opts.maxAgeHours) * 3_600_000);

    return this.sessionRepo
      .createQueryBuilder('session')
      .where('session.converted = :converted', { converted: false })
      .andWhere('session.lastSeenAt BETWEEN :since AND :idleBefore', { since, idleBefore })
      .andWhere('session.searchCount > 0')
      .andWhere('(session.viewCount > 0 OR session.clickCount > 0)')
      .andWhere('session.stageReached <> :completed', { completed: 'booking_completed' })
      .orderBy('session.lastSeenAt', 'DESC')
      .take(Math.max(1, Math.min(200, opts.limit)))
      .getMany();
  }

  /** Already-notified / already-seen listings for a visitor, used as excludes. */
  async getTouchedPropertyIds(opts: { deviceId?: string | null; customerId?: string | null; withinDays: number; limit?: number }): Promise<string[]> {
    const since = new Date(Date.now() - Math.max(1, opts.withinDays) * 86_400_000);
    const deviceId = clean(opts.deviceId) || null;
    const customerId = clean(opts.customerId) || null;
    if (!deviceId && !customerId) return [];

    const qb = this.eventRepo
      .createQueryBuilder('event')
      .select('DISTINCT event.propertyId', 'propertyId')
      .where('event.createdAt > :since', { since })
      .andWhere('event.propertyId IS NOT NULL');

    if (deviceId && customerId) {
      qb.andWhere('(event.deviceId = :deviceId OR event.customerId = :customerId)', { deviceId, customerId });
    } else if (deviceId) {
      qb.andWhere('event.deviceId = :deviceId', { deviceId });
    } else {
      qb.andWhere('event.customerId = :customerId', { customerId });
    }
    qb.take(Math.min(400, opts.limit ?? 200));

    const rows = await qb.getRawMany<{ propertyId: string }>();
    return rows.map((row) => row.propertyId).filter(Boolean);
  }

  async getFunnel(sessionId: string): Promise<{ session: UserSessionEntity | null; events: FunnelEventEntity[] }> {
    const id = clean(sessionId);
    if (!id) return { session: null, events: [] };
    const [session, events] = await Promise.all([
      this.sessionRepo.findOne({ where: { id } }),
      this.eventRepo.find({ where: { sessionId: id }, order: { createdAt: 'ASC' }, take: 200 }),
    ]);
    return { session, events };
  }

  async listSessions(dto: {
    page?: number;
    limit?: number;
    deviceId?: string | null;
    customerId?: string | null;
    stage?: string | null;
    converted?: boolean | null;
  }): Promise<{ sessions: UserSessionEntity[]; total: number; page: number; limit: number }> {
    const page = Math.max(1, Number(dto.page) || 1);
    const limit = Math.max(1, Math.min(100, Number(dto.limit) || 20));
    const qb = this.sessionRepo.createQueryBuilder('session').orderBy('session.lastSeenAt', 'DESC');

    if (clean(dto.deviceId)) qb.andWhere('session.deviceId = :deviceId', { deviceId: clean(dto.deviceId) });
    if (clean(dto.customerId)) qb.andWhere('session.customerId = :customerId', { customerId: clean(dto.customerId) });
    if (clean(dto.stage)) qb.andWhere('session.stageReached = :stage', { stage: clean(dto.stage) });
    if (typeof dto.converted === 'boolean') qb.andWhere('session.converted = :converted', { converted: dto.converted });

    const [sessions, total] = await qb.skip((page - 1) * limit).take(limit).getManyAndCount();
    return { sessions, total, page, limit };
  }

  /** Aggregated funnel counts for the admin dashboard. */
  async getFunnelSummary(opts: { withinDays: number }): Promise<Record<string, number>> {
    const since = new Date(Date.now() - Math.max(1, opts.withinDays) * 86_400_000);
    const rows = await this.eventRepo
      .createQueryBuilder('event')
      .select('event.stage', 'stage')
      .addSelect('COUNT(DISTINCT event.sessionId)', 'sessions')
      .where('event.createdAt > :since', { since })
      .groupBy('event.stage')
      .getRawMany<{ stage: string; sessions: string }>();

    const out: Record<string, number> = {};
    for (const stage of Object.keys(FUNNEL_STAGE_RANK)) out[stage] = 0;
    for (const row of rows) out[row.stage] = Number(row.sessions ?? 0);
    return out;
  }

  /** Marks sessions with no activity inside the idle window as closed. */
  async closeIdleSessions(): Promise<number> {
    const cutoff = new Date(Date.now() - this.idleMs);
    const result = await this.sessionRepo.update({ lastSeenAt: LessThan(cutoff), endedAt: IsNull() }, { endedAt: new Date() });
    return Number(result.affected ?? 0);
  }

  minutesIdle(session: UserSessionEntity): number {
    return Math.max(0, Math.round((Date.now() - new Date(session.lastSeenAt).getTime()) / 60_000));
  }

  async countSessionsSince(since: Date): Promise<number> {
    return this.sessionRepo.count({ where: { startedAt: MoreThan(since) } });
  }
}
