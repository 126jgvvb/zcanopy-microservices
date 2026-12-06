import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, In, Repository } from 'typeorm';
import { ClientProxy } from '@nestjs/microservices';
import Redis from 'ioredis';
import { firstValueFrom, lastValueFrom, timeout } from 'rxjs';
import {
  BROADCAST_CHANNELS,
  NotificationBroadcastEntity,
  type BroadcastChannel,
} from '../entity/notification-broadcast.entity';
import { NotificationRecipientEntity } from '../entity/notification-recipient.entity';
import { runChannels } from './channel-runner';

export interface CreateBroadcastDto {
  title?: string;
  body?: string;
  type?: string;
  audience?: string;
  channels?: string[];
  targets?: { customers?: string[]; brokers?: string[] };
  imageUrl?: string;
  deepLink?: string;
  dryRun?: boolean;
  /** Opt out of inline delivery for very large audiences. */
  async?: boolean;
  createdById?: string;
  createdByEmail?: string;
}

/** One line per recipient, returned to the dashboard so failures are visible. */
export interface BroadcastItemResult {
  recipientKey: string;
  name: string;
  status: string;
  channels: Record<string, { ok: boolean; detail?: string }>;
  error: string;
}

const AUDIENCES = ['all', 'customers', 'brokers', 'individuals'];
const PAGE_SIZE = 200;
const LEASE_KEY = 'jobs:admin:broadcast:lease';

function envInt(name: string, fallback: number): number {
  const parsed = Number(process.env[name]);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

/**
 * Admin broadcast pipeline: audience -> recipient queue -> per-recipient,
 * per-channel dispatch.
 *
 * Isolation is the whole design:
 *  - a recipient whose push fails still gets the email, the SMS and the inbox row
 *  - one recipient failing (bad address, provider 500) never aborts the batch
 *  - a channel with no data for that recipient (no phone, no token) is reported
 *    as failed-but-expected rather than crashing the row
 *  - the ledger write and the roll-up refresh are both best-effort so a
 *    notification is never "lost" because bookkeeping hiccuped
 */
@Injectable()
export class BroadcastService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(BroadcastService.name);
  private timer: ReturnType<typeof setInterval> | null = null;
  private redis: Redis | null = null;
  private readonly leaseOwner = `${process.env.HOSTNAME || 'admin'}-${Math.random().toString(36).slice(2, 8)}`;
  private running = false;

  constructor(
    @InjectRepository(NotificationBroadcastEntity)
    private readonly broadcasts: Repository<NotificationBroadcastEntity>,
    @InjectRepository(NotificationRecipientEntity)
    private readonly recipients: Repository<NotificationRecipientEntity>,
    private readonly dataSource: DataSource,
    @Inject('CUSTOMER_CLIENT') private readonly customerClient: any,
    @Inject('BROKER_CLIENT') private readonly brokerClient: any,
    // Same Redis transport the admin service already uses for
    // send_admin_message_email/_sms, so the notification app's subscribers see it.
    @Inject('REDIS_CLIENT') private readonly notificationClient: ClientProxy,
  ) {}

  async onModuleInit(): Promise<void> {
    if (process.env.BROADCAST_JOBS_ENABLED === 'false') return;

    this.redis = new Redis({
      host: process.env.REDIS_HOST || 'localhost',
      port: Number(process.env.REDIS_PORT) || 6379,
      password: process.env.REDIS_PASSWORD || undefined,
      db: Number(process.env.REDIS_DB) || 0,
      connectTimeout: 10_000,
      retryStrategy: (times) => Math.min(times * 500, 5000),
      maxRetriesPerRequest: 3,
    });
    this.redis.on('error', (err: Error) => this.logger.warn(`Broadcast Redis error: ${err.message}`));

    await this.assertSchema('admin', ['notification_broadcasts', 'notification_recipients']);
    // A publisher that never connects is the single most common reason a
    // broadcast looks delivered while nothing arrives.
    try {
      await this.redis.ping();
    } catch (err) {
      this.logger.error(`Broadcast publisher cannot reach Redis: ${(err as Error).message}`);
    }

    const seconds = envInt('BROADCAST_TICK_SECONDS', 20);
    // Recovery first: a pod that restarted mid-batch used to leave every claimed
    // recipient stuck in 'processing' forever, which is exactly what "all showing
    // processing, none delivered" looks like. Nothing depends on the ticker for
    // normal delivery now — sends happen inline in the request.
    await this.recoverStalled();

    this.timer = setInterval(() => {
      this.tick().catch((err: Error) => this.logger.error(`Broadcast tick failed: ${err.message}`));
    }, seconds * 1000);
  }

  async onModuleDestroy(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    if (this.redis) await this.redis.quit().catch(() => undefined);
  }

  // ------------------------------------------------------------------ API

  /**
   * Creates a broadcast and, by default, **delivers it before returning**.
   *
   * The previous design only wrote a queue row and waited for a ticker, which
   * meant (a) nothing appeared to happen, (b) a pod restart mid-batch left every
   * recipient stuck in 'processing' with no recovery path, and (c) failures never
   * reached the admin. Delivery is now inline, chunked for memory, and every
   * recipient's per-channel outcome comes back in the response.
   */
  async createBroadcast(
    dto: CreateBroadcastDto,
  ): Promise<{
    success: boolean;
    id: string;
    recipients: number;
    channels: BroadcastChannel[];
    delivered: number;
    partial: number;
    failed: number;
    skipped: number;
    async: boolean;
    items: BroadcastItemResult[];
  }> {
    const title = String(dto.title ?? '').trim();
    const body = String(dto.body ?? '').trim();
    if (!title || !body) throw new BadRequestException('title and body are required');
    if (title.length > 120) throw new BadRequestException('title is too long (max 120 characters)');
    if (body.length > 2000) throw new BadRequestException('body is too long (max 2000 characters)');

    const audience = String(dto.audience ?? 'all').trim().toLowerCase();
    if (!AUDIENCES.includes(audience)) throw new BadRequestException(`audience must be one of ${AUDIENCES.join(', ')}`);

    const targets = dto.targets ?? {};
    const individualCount =
      this.unique((targets.customers ?? []).map(String)).length + this.unique((targets.brokers ?? []).map(String)).length;
    const channels = this.normalizeChannels(dto.channels, audience, individualCount);

    if (audience === 'individuals') {
      const customers = this.unique((targets.customers ?? []).map(String));
      const brokers = this.unique((targets.brokers ?? []).map(String));
      if (!customers.length && !brokers.length) {
        throw new BadRequestException('individuals audience needs customer ids or broker codes');
      }
      if (customers.length + brokers.length > 5000) {
        throw new BadRequestException('too many individual targets — use an audience category instead');
      }
    }

    const row = await this.broadcasts.save(
      this.broadcasts.create({
        title,
        body,
        type: String(dto.type ?? 'announcement').trim() || 'announcement',
        audience: audience as NotificationBroadcastEntity['audience'],
        channelsJson: JSON.stringify(channels),
        targetingJson: JSON.stringify({
          customers: this.unique((targets.customers ?? []).map(String)),
          brokers: this.unique((targets.brokers ?? []).map(String)),
        }),
        status: 'running',
        startedAt: new Date(),
        dryRun: Boolean(dto.dryRun),
        imageUrl: String(dto.imageUrl ?? '').trim(),
        deepLink: String(dto.deepLink ?? '').trim(),
        createdById: String(dto.createdById ?? ''),
        createdByEmail: String(dto.createdByEmail ?? ''),
      }),
    );

    // Expand the whole audience now — this is the same paging the ticker used,
    // just driven by the request instead of a future tick.
    const expandStart = Date.now();
    while (!row.expanded) {
      await this.expand(row);
      if (Date.now() - expandStart > envInt('BROADCAST_EXPAND_BUDGET_MS', 20_000)) {
        this.logger.warn(`Broadcast ${row.id}: expansion budget reached at ${row.recipientTotal} recipients`);
        break;
      }
    }
    row.recipientTotal = await this.recipients.count({ where: { broadcastId: row.id } });
    await this.broadcasts.save(row);

    const queued = await this.recipients.find({
      where: { broadcastId: row.id, status: In(['pending', 'processing']) },
      take: envInt('BROADCAST_MAX_RECIPIENTS', 25_000),
    });

    // opt-in background mode for genuinely huge sends
    if (dto.async && queued.length > envInt('BROADCAST_SYNC_LIMIT', 500)) {
      this.logger.log(`Broadcast ${row.id}: ${queued.length} recipients left queued for the dispatcher`);
      return {
        success: true,
        id: row.id,
        recipients: row.recipientTotal,
        channels,
        delivered: 0,
        partial: 0,
        failed: 0,
        skipped: row.dryRun ? queued.length : 0,
        async: true,
        items: [],
      };
    }

    const outcome = await this.deliverNow(row, queued, channels);

    return {
      success: outcome.failed === 0,
      id: row.id,
      recipients: row.recipientTotal,
      channels,
      ...outcome,
      async: false,
    };
  }

  /**
   * Delivers every recipient inline in bounded chunks. Concurrency is capped so a
   * large audience cannot exhaust the Postgres pool or the container heap, and one
   * recipient's failure can never abort the batch.
   */
  private async deliverNow(
    broadcast: NotificationBroadcastEntity,
    rows: NotificationRecipientEntity[],
    channels: BroadcastChannel[],
  ): Promise<{ delivered: number; partial: number; failed: number; skipped: number; items: BroadcastItemResult[] }> {
    const concurrency = envInt('BROADCAST_CONCURRENCY', 10);
    const summary = { delivered: 0, partial: 0, failed: 0, skipped: 0, items: [] as BroadcastItemResult[] };

    if (broadcast.dryRun) {
      summary.skipped = rows.length;
      summary.items = rows.map((row) => ({
        recipientKey: row.recipientKey,
        name: row.name,
        status: 'would-send',
        channels: {},
        error: '',
      }));
      await this.broadcasts.update(
        { id: broadcast.id },
        { status: 'completed', completedAt: new Date(), skippedCount: rows.length },
      );
      this.logger.log(`Broadcast ${broadcast.id} dry run: ${rows.length} recipient(s) resolved, nothing sent`);
      return summary;
    }

    for (let index = 0; index < rows.length; index += concurrency) {
      const chunk = rows.slice(index, index + concurrency);
      const results = await Promise.allSettled(chunk.map((row) => this.dispatch(broadcast, row, channels)));

      results.forEach((result, i) => {
        const row = chunk[i];
        if (result.status === 'fulfilled') {
          const report = result.value;
          if (report.status === 'sent') summary.delivered += 1;
          else if (report.status === 'partial') summary.partial += 1;
          else summary.failed += 1;
          summary.items.push({
            recipientKey: row.recipientKey,
            name: row.name,
            status: report.status,
            channels: report.outcomes,
            error: report.error,
          });
          return;
        }

        // A crash inside dispatch must still leave a usable record.
        summary.failed += 1;
        summary.items.push({
          recipientKey: row.recipientKey,
          name: row.name,
          status: 'failed',
          channels: {},
          error: (result.reason as Error)?.message || 'unknown error',
        });
        this.recipients
          .update({ id: row.id }, { status: 'failed', lastError: (result.reason as Error)?.message ?? 'crash' })
          .catch(() => undefined);
      });
    }

    await this.broadcasts
      .update(
        { id: broadcast.id },
        {
          status: 'completed',
          completedAt: new Date(),
          expanded: true,
          sentCount: summary.delivered,
          failedCount: summary.failed,
          skippedCount: summary.skipped,
          countersJson: JSON.stringify({
            sent: summary.delivered,
            partial: summary.partial,
            failed: summary.failed,
            channels: channels.join(','),
          }),
        },
      )
      .catch((err: Error) => this.logger.warn(`Broadcast ledger update failed: ${err.message}`));

    this.logger.log(
      `Broadcast ${broadcast.id} delivered inline: sent=${summary.delivered} partial=${summary.partial} failed=${summary.failed} of ${rows.length}`,
    );
    return summary;
  }

  private normalizeChannels(input?: string[], audience = 'all', individualCount = 0): BroadcastChannel[] {
    const requested = (input ?? []).map((channel) => String(channel).trim().toLowerCase());
    const valid = BROADCAST_CHANNELS.filter((channel) => requested.includes(channel));
    if (!valid.length) throw new BadRequestException(`select at least one channel: ${BROADCAST_CHANNELS.join(', ')}`);

    // Carrier metering rule carried over from the previous broadcast endpoint:
    // SMS is never fanned out to a whole category. It stays available for a
    // short explicit list, and BROADCAST_ALLOW_SMS_FANOUT overrides it.
    if (valid.includes('sms') && process.env.BROADCAST_ALLOW_SMS_FANOUT !== 'true') {
      const cap = envInt('BROADCAST_SMS_INDIVIDUAL_CAP', 100);
      if (audience !== 'individuals' || individualCount > cap) {
        throw new BadRequestException(
          `SMS can only be sent to at most ${cap} individually selected recipients, not to a whole category. Use push, email or in-app to broadcast.`,
        );
      }
    }
    return [...valid];
  }

  private unique(values: string[]): string[] {
    return [...new Set(values.map((value) => value.trim()).filter(Boolean))];
  }

  async listBroadcasts(query: { page?: number; limit?: number; status?: string }): Promise<{
    broadcasts: NotificationBroadcastEntity[];
    total: number;
    page: number;
    limit: number;
  }> {
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.max(1, Math.min(100, Number(query.limit) || 20));
    const qb = this.broadcasts.createQueryBuilder('broadcast').orderBy('broadcast.createdAt', 'DESC');
    if (query.status) qb.andWhere('broadcast.status = :status', { status: query.status });
    const [broadcasts, total] = await qb.skip((page - 1) * limit).take(limit).getManyAndCount();
    return { broadcasts, total, page, limit };
  }

  async getBroadcast(id: string, query: { page?: number; limit?: number; status?: string } = {}) {
    const broadcast = await this.broadcasts.findOne({ where: { id: String(id ?? '') } });
    if (!broadcast) throw new BadRequestException('Broadcast not found');

    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.max(1, Math.min(100, Number(query.limit) || 25));
    const qb = this.recipients
      .createQueryBuilder('recipient')
      .where('recipient.broadcastId = :id', { id: broadcast.id })
      .orderBy('recipient.createdAt', 'DESC');
    if (query.status) qb.andWhere('recipient.status = :status', { status: query.status });
    const [rows, total] = await qb.skip((page - 1) * limit).take(limit).getManyAndCount();

    return {
      broadcast,
      recipients: rows.map((row) => ({
        id: row.id,
        recipientKey: row.recipientKey,
        recipientType: row.recipientType,
        name: row.name,
        email: row.email,
        phone: row.phone,
        status: row.status,
        attemptCount: row.attemptCount,
        lastError: row.lastError,
        channelsJson: row.channelsJson,
        dispatchedAt: row.dispatchedAt,
      })),
      total,
      page,
      limit,
      breakdown: await this.breakdown(broadcast.id),
    };
  }

  private async breakdown(broadcastId: string): Promise<Record<string, number>> {
    const rows = await this.recipients
      .createQueryBuilder('recipient')
      .select('recipient.status', 'status')
      .addSelect('COUNT(*)', 'count')
      .where('recipient.broadcastId = :broadcastId', { broadcastId })
      .groupBy('recipient.status')
      .getRawMany<{ status: string; count: string }>();

    const out: Record<string, number> = {};
    for (const row of rows) out[row.status] = Number(row.count ?? 0);
    return out;
  }

  async cancelBroadcast(id: string): Promise<{ success: boolean; skipped: number }> {
    const broadcast = await this.broadcasts.findOne({ where: { id: String(id ?? '') } });
    if (!broadcast) throw new BadRequestException('Broadcast not found');

    const pending = await this.recipients.update(
      { broadcastId: broadcast.id, status: In(['pending', 'processing']) },
      { status: 'skipped', lastError: 'cancelled by admin' },
    );
    broadcast.status = 'cancelled';
    broadcast.completedAt = new Date();
    await this.broadcasts.save(broadcast);
    return { success: true, skipped: Number(pending.affected ?? 0) };
  }

  async retryBroadcast(id: string): Promise<{ success: boolean; requeued: number }> {
    const broadcast = await this.broadcasts.findOne({ where: { id: String(id ?? '') } });
    if (!broadcast) throw new BadRequestException('Broadcast not found');

    const requeued = await this.recipients.update(
      { broadcastId: broadcast.id, status: In(['failed', 'partial']) },
      { status: 'pending', nextAttemptAt: new Date(), lastError: '' },
    );
    broadcast.status = 'queued';
    broadcast.completedAt = null;
    await this.broadcasts.save(broadcast);
    this.logger.log(`Broadcast ${broadcast.id} retried: ${requeued.affected ?? 0} recipient(s) re-queued`);
    return { success: true, requeued: Number(requeued.affected ?? 0) };
  }

  // -------------------------------------------------------------- pipeline

  private async acquireLease(): Promise<boolean> {
    if (!this.redis) return true;
    try {
      return (await this.redis.set(LEASE_KEY, this.leaseOwner, 'EX', envInt('BROADCAST_LEASE_SECONDS', 55), 'NX')) === 'OK';
    } catch {
      return true;
    }
  }

  private async releaseLease(): Promise<void> {
    if (!this.redis) return;
    try {
      await this.redis.eval(
        `if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) else return 0 end`,
        1,
        LEASE_KEY,
        this.leaseOwner,
      );
    } catch {
      /* expires on its own */
    }
  }

  /**
   * Puts rows stuck in 'processing' back in play: claimed but never finished
   * (restart, crash, timeout) after a grace period. Bounded attempts so a
   * genuinely poison recipient eventually stops retrying.
   */
  async recoverStalled(): Promise<number> {
    const graceMinutes = envInt('BROADCAST_STALL_GRACE_MINUTES', 3);
    const cutoff = new Date(Date.now() - graceMinutes * 60_000);
    const maxAttempts = envInt('BROADCAST_MAX_ATTEMPTS', 5);

    try {
      const stalled = await this.recipients
        .createQueryBuilder()
        .update(NotificationRecipientEntity)
        .set({
          status: 'pending',
          lastError: 'requeued after a stalled dispatch',
          nextAttemptAt: new Date(),
        })
        .where("status = 'processing'")
        .andWhere('"updatedAt" < :cutoff', { cutoff })
        .andWhere('"attemptCount" < :maxAttempts', { maxAttempts })
        .execute();

      const abandoned = await this.recipients
        .createQueryBuilder()
        .update(NotificationRecipientEntity)
        .set({ status: 'failed', lastError: 'gave up after repeated stalled attempts' })
        .where("status = 'processing'")
        .andWhere('"attemptCount" >= :maxAttempts', { maxAttempts })
        .execute();

      const requeued = Number(stalled.affected ?? 0);
      const given = Number(abandoned.affected ?? 0);
      if (requeued || given) {
        this.logger.warn(`Recovered ${requeued} stalled recipient(s); gave up on ${given}`);
        await this.reapOrphanBroadcasts();
      }
      return requeued;
    } catch (err) {
      this.logger.warn(`Stalled-recipient recovery skipped: ${(err as Error).message}`);
      return 0;
    }
  }

  /** Any broadcast whose recipients are all finished gets closed out. */
  private async reapOrphanBroadcasts(): Promise<void> {
    const open = await this.broadcasts.find({
      where: { status: In(['running', 'queued']) },
      order: { createdAt: 'DESC' },
      take: 20,
    });
    await this.finalise(open.map((row) => row.id));
  }

  async tick(): Promise<Record<string, unknown>> {
    if (this.running) return { skipped: 'already-running' };
    if (!(await this.acquireLease())) return { skipped: 'leased' };

    this.running = true;
    let recovered = 0;
    let dispatched = 0;

    try {
      recovered = await this.recoverStalled();

      // Only explicitly-async broadcasts are drained here; normal sends were
      // delivered inside the create request.
      const pending = await this.broadcasts.find({
        where: { status: In(['queued', 'running']) },
        order: { createdAt: 'ASC' },
        take: 10,
      });

      for (const broadcast of pending) {
        try {
          if (!broadcast.expanded) await this.expand(broadcast);
          if (!broadcast.startedAt) broadcast.startedAt = new Date();
          broadcast.status = 'running';
          await this.broadcasts.save(broadcast);
          dispatched += await this.drain(broadcast);
        } catch (err) {
          this.logger.error(`Broadcast ${broadcast.id} pass failed: ${(err as Error).message}`);
        }
      }

      await this.finalise(pending.map((row) => row.id));
      if (recovered || dispatched) this.logger.log(`Broadcast sweep recovered=${recovered} dispatched=${dispatched}`);
      return { recovered, dispatched, broadcasts: pending.length };
    } finally {
      this.running = false;
      await this.releaseLease();
    }
  }

  /** Pages the audience into recipient rows, a chunk per tick. */
  private async expand(broadcast: NotificationBroadcastEntity): Promise<number> {
    if (broadcast.audience === 'individuals') {
      const added = await this.expandIndividuals(broadcast);
      broadcast.expanded = true;
      broadcast.customersDone = true;
      broadcast.brokersDone = true;
      return added;
    }

    const cap = envInt('BROADCAST_MAX_RECIPIENTS', 25_000);
    const wantsCustomers = broadcast.audience === 'all' || broadcast.audience === 'customers';
    const wantsBrokers = broadcast.audience === 'all' || broadcast.audience === 'brokers';
    let added = 0;

    if (wantsCustomers && !broadcast.customersDone && broadcast.recipientTotal < cap) {
      const page = (broadcast.customerPage || 0) + 1;
      const outcome = await this.fetchCustomers(broadcast, page, cap);
      broadcast.customerPage = page;
      added += outcome.added;
      if (outcome.exhausted || broadcast.recipientTotal + added >= cap) broadcast.customersDone = true;
    }

    if (wantsBrokers && !broadcast.brokersDone && broadcast.recipientTotal + added < cap) {
      const page = (broadcast.brokerPage || 0) + 1;
      const outcome = await this.fetchBrokers(broadcast, page, cap);
      broadcast.brokerPage = page;
      added += outcome.added;
      if (outcome.exhausted || broadcast.recipientTotal + added >= cap) broadcast.brokersDone = true;
    }

    broadcast.recipientTotal = Number(broadcast.recipientTotal || 0) + added;
    broadcast.expanded = (!wantsCustomers || broadcast.customersDone) && (!wantsBrokers || broadcast.brokersDone);
    return added;
  }

  private async fetchCustomers(
    broadcast: NotificationBroadcastEntity,
    page: number,
    cap: number,
  ): Promise<{ added: number; exhausted: boolean }> {
    let customers: Array<Record<string, unknown>> = [];

    try {
      const response: any = await firstValueFrom(
        this.customerClient
          .getService('CustomerService')
          .getAllCustomers({ page, limit: PAGE_SIZE, search: '' })
          .pipe(timeout(10_000)),
      );
      customers = Array.isArray(response?.customers) ? response.customers : [];
    } catch (err) {
      this.logger.warn(`Broadcast ${broadcast.id}: customer page ${page} failed: ${(err as Error).message}`);
      // Treat a failed page as terminal rather than retrying it every tick and
      // stalling the rest of the audience behind it.
      return { added: 0, exhausted: true };
    }

    const rows = customers
      .map((customer) => {
        const id = String(customer.id ?? '').trim();
        if (!id) return null;
        return this.recipients.create({
          broadcastId: broadcast.id,
          recipientType: 'customer',
          recipientKey: `customer:${id}`,
          customerId: id,
          name: `${String(customer.firstName ?? '')} ${String(customer.lastName ?? '')}`.trim() || String(customer.email ?? ''),
          email: String(customer.email ?? ''),
          phone: String(customer.phoneNumber ?? ''),
          status: broadcast.dryRun ? 'skipped' : 'pending',
          lastError: broadcast.dryRun ? 'dry run' : '',
          nextAttemptAt: new Date(),
        });
      })
      .filter(Boolean)
      .slice(0, Math.max(0, cap - broadcast.recipientTotal)) as NotificationRecipientEntity[];

    if (rows.length) await this.insertIgnore(rows);
    return { added: rows.length, exhausted: customers.length < PAGE_SIZE };
  }

  private async fetchBrokers(
    broadcast: NotificationBroadcastEntity,
    page: number,
    cap: number,
  ): Promise<{ added: number; exhausted: boolean }> {
    let brokers: Array<Record<string, unknown>> = [];

    try {
      const response: any = await firstValueFrom(
        this.brokerClient.getService('BrokerService').GetAllBrokers({ page, limit: PAGE_SIZE }).pipe(timeout(10_000)),
      );
      brokers = Array.isArray(response?.brokers) ? response.brokers : [];
    } catch (err) {
      this.logger.warn(`Broadcast ${broadcast.id}: broker page ${page} failed: ${(err as Error).message}`);
      return { added: 0, exhausted: true };
    }

    const rows = brokers
      .map((broker) => {
        const code = String(broker.brokerCode ?? '').trim();
        if (!code) return null;
        return this.recipients.create({
          broadcastId: broadcast.id,
          recipientType: 'broker',
          recipientKey: `broker:${code}`,
          brokerCode: code,
          name: String(broker.brokerBrandName ?? broker.title ?? broker.username ?? ''),
          email: String(broker.email ?? ''),
          phone: String(broker.phoneNumber ?? ''),
          status: broadcast.dryRun ? 'skipped' : 'pending',
          lastError: broadcast.dryRun ? 'dry run' : '',
          nextAttemptAt: new Date(),
        });
      })
      .filter(Boolean)
      .slice(0, Math.max(0, cap - broadcast.recipientTotal)) as NotificationRecipientEntity[];

    if (rows.length) await this.insertIgnore(rows);
    return { added: rows.length, exhausted: brokers.length < PAGE_SIZE };
  }

  private async expandIndividuals(broadcast: NotificationBroadcastEntity): Promise<number> {
    let targeting: { customers?: string[]; brokers?: string[] } = {};
    try {
      targeting = JSON.parse(broadcast.targetingJson) as typeof targeting;
    } catch {
      targeting = {};
    }

    const rows: NotificationRecipientEntity[] = [];

    for (const id of this.unique((targeting.customers ?? []).map(String))) {
      let profile: Record<string, unknown> | null = null;
      try {
        const response: any = await firstValueFrom(
          this.customerClient.getService('CustomerService').GetProfile({ customerId: id }).pipe(timeout(6000)),
        );
        profile = response?.customer ?? response ?? null;
      } catch (err) {
        this.logger.warn(`Individual customer ${id} lookup failed: ${(err as Error).message}`);
      }
      rows.push(
        this.recipients.create({
          broadcastId: broadcast.id,
          recipientType: 'customer',
          recipientKey: `customer:${id}`,
          customerId: id,
          name: profile ? `${String(profile.firstName ?? '')} ${String(profile.lastName ?? '')}`.trim() : '',
          email: profile ? String(profile.email ?? '') : '',
          phone: profile ? String(profile.phoneNumber ?? '') : '',
          status: broadcast.dryRun ? 'skipped' : 'pending',
          lastError: broadcast.dryRun ? 'dry run' : '',
          nextAttemptAt: new Date(),
        }),
      );
    }

    for (const code of this.unique((targeting.brokers ?? []).map(String))) {
      let broker: Record<string, unknown> | null = null;
      try {
        const response: any = await firstValueFrom(
          this.brokerClient.getService('BrokerService').GetBrokerByCode({ brokerCode: code }).pipe(timeout(6000)),
        );
        broker = response?.broker ?? response ?? null;
      } catch (err) {
        this.logger.warn(`Individual broker ${code} lookup failed: ${(err as Error).message}`);
      }
      rows.push(
        this.recipients.create({
          broadcastId: broadcast.id,
          recipientType: 'broker',
          recipientKey: `broker:${code}`,
          brokerCode: code,
          name: broker ? String(broker.brokerBrandName ?? broker.username ?? '') : '',
          email: broker ? String(broker.email ?? '') : '',
          phone: broker ? String(broker.phoneNumber ?? '') : '',
          status: broadcast.dryRun ? 'skipped' : 'pending',
          lastError: broadcast.dryRun ? 'dry run' : '',
          nextAttemptAt: new Date(),
        }),
      );
    }

    if (rows.length) await this.insertIgnore(rows);
    return rows.length;
  }

  private async insertIgnore(rows: NotificationRecipientEntity[]): Promise<void> {
    // Chunked insert keeps the statement (and memory) bounded on large audiences.
    for (let index = 0; index < rows.length; index += 500) {
      await this.recipients
        .createQueryBuilder()
        .insert()
        .into(NotificationRecipientEntity)
        .values(rows.slice(index, index + 500))
        .orIgnore()
        .execute();
    }
  }

  private async drain(broadcast: NotificationBroadcastEntity): Promise<number> {
    const table = this.recipients.metadata.tableName;
    let claimed: NotificationRecipientEntity[] = [];

    try {
      claimed = await this.recipients.query(
        `WITH picked AS (
           SELECT id FROM "${table}"
           WHERE "broadcastId" = $1 AND status = 'pending' AND "nextAttemptAt" <= NOW()
           ORDER BY "nextAttemptAt" ASC
           LIMIT $2
           FOR UPDATE SKIP LOCKED
         )
         UPDATE "${table}" r
         SET status = 'processing', "attemptCount" = r."attemptCount" + 1
         FROM picked p WHERE r.id = p.id
         RETURNING r.*`,
        [broadcast.id, envInt('BROADCAST_BATCH_SIZE', 25)],
      );
    } catch (err) {
      this.logger.warn(`Broadcast claim failed for ${broadcast.id}: ${(err as Error).message}`);
      return 0;
    }

    if (!claimed.length) return 0;

    const channels = this.normalizeChannelsSafe(broadcast.channelsJson);
    let processed = 0;

    for (const recipient of claimed) {
      try {
        await this.dispatch(broadcast, recipient, channels);
      } catch (err) {
        // Never let one recipient abort the rest of the batch.
        this.logger.error(`Broadcast ${broadcast.id} recipient ${recipient.recipientKey} crashed: ${(err as Error).message}`);
        await this.recipients
          .update(
            { id: recipient.id },
            {
              status: Number(recipient.attemptCount) >= 4 ? 'failed' : 'pending',
              lastError: (err as Error).message,
              nextAttemptAt: new Date(Date.now() + 60_000 * Math.max(1, Number(recipient.attemptCount ?? 1))),
            },
          )
          .catch(() => undefined);
      }
      processed += 1;
    }

    return processed;
  }

  private normalizeChannelsSafe(raw: string): BroadcastChannel[] {
    try {
      const parsed = JSON.parse(raw) as unknown;
      const list = Array.isArray(parsed) ? parsed.map(String) : [];
      return BROADCAST_CHANNELS.filter((channel) => list.includes(channel));
    } catch {
      return [];
    }
  }

  /**
   * Publishes to the notification service and *waits for the write*.
   *
   * ClientProxy.emit() connects eagerly but reports its errors only to a
   * subscriber, so the previous fire-and-forget calls made a dead Redis, a
   * missing pattern, or an unreachable notification service completely silent:
   * the broadcast looked delivered while nothing was sent. Failures now reject,
   * which runChannels records per channel.
   */
  private async emit(channel: string, payload: Record<string, unknown>): Promise<void> {
    await lastValueFrom(
      this.notificationClient.emit(channel, payload).pipe(timeout(5000)),
      { defaultValue: undefined },
    );
  }

  /** Every channel for one recipient, independently. */
  private async dispatch(
    broadcast: NotificationBroadcastEntity,
    recipient: NotificationRecipientEntity,
    channels: BroadcastChannel[],
  ): Promise<{
    status: 'sent' | 'partial' | 'failed';
    outcomes: Record<string, { ok: boolean; detail?: string }>;
    error: string;
  }> {
    const isBroker = recipient.recipientType === 'broker';
    const dataJson = JSON.stringify({
      broadcastId: broadcast.id,
      type: broadcast.type,
      deepLink: broadcast.deepLink,
      imageUrl: broadcast.imageUrl,
      ...(broadcast.deepLink ? { deepLink: broadcast.deepLink } : {}),
    });

    const push = async () => {
      if (isBroker) {
        const tokens = await this.brokerTokens(String(recipient.brokerCode ?? ''));
        if (!tokens.length) return { success: false, message: 'no registered devices' };
        await this.emit('send_broker_fcm_notification', {
          brokerCode: recipient.brokerCode,
          title: broadcast.title,
          body: broadcast.body,
          tokens,
          data: { type: broadcast.type, broadcastId: broadcast.id },
        });
        return { success: true, message: `push -> ${tokens.length} device(s)` };
      }

      const tokens = await this.customerTokens(String(recipient.customerId ?? ''));
      if (!tokens.length) return { success: false, message: 'no registered devices' };
      await this.emit('send_fcm_notification', {
        customerId: recipient.customerId,
        tokens,
        title: broadcast.title,
        body: broadcast.body,
        imageUrl: broadcast.imageUrl,
        badge: 1,
        data: { type: broadcast.type, broadcastId: broadcast.id, deepLink: broadcast.deepLink },
      });
      return { success: true, message: `push -> ${tokens.length} device(s)` };
    };

    const email = async () => {
      if (!recipient.email) return { success: false, message: 'no email on file' };
      await this.emit('send_admin_message_email', {
        recipientEmail: recipient.email,
        recipientName: recipient.name,
        subject: broadcast.title,
        body: broadcast.body,
      });
      return { success: true, message: `email -> ${recipient.email}` };
    };

    const sms = async () => {
      if (!recipient.phone) return { success: false, message: 'no phone on file' };
      await this.emit('send_admin_message_sms', {
        recipientPhone: recipient.phone,
        recipientName: recipient.name,
        body: broadcast.body,
      });
      return { success: true, message: `sms -> ${recipient.phone}` };
    };

    // The in-app inbox is a different channel from push: a device with no token
    // still gets the message waiting inside the app.
    const inbox = async () => {
      if (isBroker) {
        await this.emit('save_broker_notification', {
          brokerCode: recipient.brokerCode,
          type: broadcast.type,
          channel: 'inbox',
          title: broadcast.title,
          content: broadcast.body,
        });
        return { success: true, message: 'broker inbox' };
      }
      if (!recipient.customerId) return { success: false, message: 'no customer id' };
      const response: any = await firstValueFrom(
        this.customerClient
          .getService('CustomerService')
          .CreateNotification({
            customerId: recipient.customerId,
            title: broadcast.title,
            body: broadcast.body,
            type: broadcast.type,
            dataJson,
          })
          .pipe(timeout(8000)),
      );
      if (response && response.success === false) return { success: false, message: response.message || 'inbox rejected' };
      return { success: true, message: 'customer inbox' };
    };

    const runners: Record<string, () => Promise<unknown>> = { inbox, push, email, sms };
    const selected: Record<string, () => Promise<unknown>> = {};
    for (const channel of channels) selected[channel] = runners[channel];

    const report = await runChannels(
      this.logger,
      `broadcast ${broadcast.id} ${recipient.recipientKey}`,
      selected,
    );

    const status = report.allOk ? 'sent' : report.anyOk ? 'partial' : 'failed';
    const error =
      status === 'sent'
        ? ''
        : Object.entries(report.outcomes)
            .filter(([, outcome]) => !outcome.ok)
            .map(([name, outcome]) => `${name}: ${outcome.detail || 'failed'}`)
            .join(' | ');

    await this.recipients
      .update(
        { id: recipient.id },
        {
          status,
          dispatchedAt: new Date(),
          channelsJson: JSON.stringify(report.outcomes),
          lastError: error,
          nextAttemptAt: new Date(Date.now() + 5 * 60_000),
        },
      )
      .catch((err: Error) => this.logger.warn(`Recipient ledger update failed: ${err.message}`));

    return { status, outcomes: report.outcomes, error };
  }

  private async customerTokens(customerId: string): Promise<string[]> {
    if (!customerId) return [];
    try {
      const response: any = await firstValueFrom(
        this.customerClient.getService('CustomerService').GetCustomerPushTokens({ customerId }).pipe(timeout(6000)),
      );
      return Array.isArray(response?.tokens) ? response.tokens.map(String) : [];
    } catch (err) {
      this.logger.warn(`Customer token lookup failed for ${customerId}: ${(err as Error).message}`);
      return [];
    }
  }

  private async brokerTokens(brokerCode: string): Promise<string[]> {
    if (!brokerCode) return [];
    try {
      const response: any = await firstValueFrom(
        this.brokerClient.getService('BrokerService').GetBrokerFcmTokens({ brokerCode }).pipe(timeout(6000)),
      );
      return Array.isArray(response?.tokens) ? response.tokens.map(String) : [];
    } catch (err) {
      this.logger.warn(`Broker token lookup failed for ${brokerCode}: ${(err as Error).message}`);
      return [];
    }
  }

  /** Refreshes the roll-up and closes out finished broadcasts. */
  private async finalise(broadcastIds: string[]): Promise<void> {
    if (!broadcastIds.length) return;

    for (const id of broadcastIds) {
      try {
        const table = this.recipients.metadata.tableName;
        const [row] = await this.dataSource.query(
          `SELECT
             COUNT(*) FILTER (WHERE status = 'sent') AS sent,
             COUNT(*) FILTER (WHERE status = 'failed') AS failed,
             COUNT(*) FILTER (WHERE status = 'skipped') AS skipped,
             COUNT(*) FILTER (WHERE status IN ('pending','processing')) AS remaining,
             COUNT(*) AS total
           FROM "${table}" WHERE "broadcastId" = $1`,
          [id],
        );

        const sent = Number(row?.sent ?? 0);
        const failed = Number(row?.failed ?? 0);
        const skipped = Number(row?.skipped ?? 0);
        const remaining = Number(row?.remaining ?? 0);
        const total = Number(row?.total ?? 0);

        const patch: Partial<NotificationBroadcastEntity> = {
          sentCount: sent,
          failedCount: failed,
          skippedCount: skipped,
          recipientTotal: total,
          countersJson: JSON.stringify({ sent, failed, skipped, remaining }),
        };

        if (remaining === 0) {
          const broadcast = await this.broadcasts.findOne({ where: { id } });
          if (broadcast?.expanded && broadcast.status !== 'cancelled') {
            patch.status = failed && !sent ? 'failed' : 'completed';
            patch.completedAt = new Date();
          }
        }

        await this.broadcasts.update({ id }, patch);
      } catch (err) {
        this.logger.warn(`Broadcast roll-up failed for ${id}: ${(err as Error).message}`);
      }
    }
  }
  /**
   * Reports required tables that do not exist yet.
   *
   * These services run with `synchronize: DB_SYNCHRONIZE !== 'false'`, so a
   * deployment that sets DB_SYNCHRONIZE=false never creates the new tables — and
   * a missing queue table makes notification features fail opaquely or silently.
   * One loud startup line names the tables and the fix instead.
   */
  private async assertSchema(label: string, tables: string[]): Promise<void> {
    if (process.env.DB_SCHEMA_CHECK === 'off') return;
    try {
      const rows = await this.dataSource.query(
        `SELECT table_name FROM information_schema.tables
          WHERE table_schema = current_schema() AND table_name = ANY($1)`,
        [tables],
      );
      const present = new Set(rows.map((row: { table_name: string }) => String(row.table_name)));
      const missing = tables.filter((table) => !present.has(table));
      if (missing.length) {
        this.logger.error(
          `${label}: missing table(s) ${missing.join(', ')} — redeploy with DB_SYNCHRONIZE unset or run scripts/sql/opportunity-alerts.sql. Notification features cannot deliver until these exist.`,
        );
      } else {
        this.logger.log(`${label}: schema OK (${tables.length} tables present)`);
      }
    } catch (err) {
      this.logger.warn(`Schema readiness check skipped: ${(err as Error).message}`);
    }
  }

}
