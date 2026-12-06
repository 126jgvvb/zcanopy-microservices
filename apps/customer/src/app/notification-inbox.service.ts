import { Injectable, Logger, Inject } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Brackets, In, Repository } from 'typeorm';
import { ClientProxy } from '@nestjs/microservices';
import { lastValueFrom, timeout } from 'rxjs';
import Redis from 'ioredis';
import { OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { CustomerNotificationEntity } from './entity/customer-notification.entity';
import { CustomerDeviceTokenEntity, PushPlatform } from './entity/customer-device-token.entity';
import { runChannels } from './channel-runner';

export interface InboxIdentity {
  customerId?: string | null;
  deviceId?: string | null;
}

interface DeliverMatchAlertDto {
  requestId?: string;
  customerId?: string;
  deviceId?: string;
  title: string;
  body: string;
  type?: string;
  dataJson?: string;
  imageUrl?: string;
  propertyId?: string;
  badge?: number;
}

const UNREAD_CACHE_PREFIX = 'cust:unread:';
const UNREAD_CACHE_SECONDS = 15;

function normalizePlatform(value: unknown): PushPlatform {
  const raw = String(value ?? '').toLowerCase();
  if (raw.includes('ios') || raw.includes('iphone') || raw.includes('darwin')) return 'ios';
  if (raw.includes('web')) return 'web';
  return 'android';
}

/**
 * Owns the customer notification inbox and the push token registry.
 *
 * Two identities share one inbox: a signed-in customer and an anonymous device.
 * Rows are written against whichever identity is known and claimed by the
 * account when the device is linked, which is what lets guests receive match
 * alerts that survive sign-in.
 */
@Injectable()
export class NotificationInboxService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(NotificationInboxService.name);
  private redis: Redis | null = null;

  constructor(
    @InjectRepository(CustomerNotificationEntity)
    private readonly inboxRepo: Repository<CustomerNotificationEntity>,
    @InjectRepository(CustomerDeviceTokenEntity)
    private readonly tokenRepo: Repository<CustomerDeviceTokenEntity>,
    @Inject('NOTIFICATION_CLIENT') private readonly notificationClient: ClientProxy,
  ) {}

  async onModuleInit(): Promise<void> {
    try {
      this.redis = new Redis({
        host: process.env.REDIS_HOST || 'localhost',
        port: Number(process.env.REDIS_PORT) || 6379,
        password: process.env.REDIS_PASSWORD || undefined,
        db: Number(process.env.REDIS_DB) || 0,
        connectTimeout: 10_000,
        retryStrategy: (times) => Math.min(times * 500, 5000),
        maxRetriesPerRequest: 3,
        lazyConnect: true,
      });
      await this.redis.connect().catch((err: Error) => {
        this.logger.warn(`Unread-count cache Redis unavailable: ${err.message}`);
        return undefined;
      });
      this.redis.on('error', (err: Error) => this.logger.debug(`Redis: ${err.message}`));
    } catch {
      this.redis = null;
    }
  }

  async onModuleDestroy(): Promise<void> {
    if (this.redis) await this.redis.quit().catch(() => undefined);
  }

  // ---------------------------------------------------------------- inbox

  /**
   * Builds the (customer OR own-device) predicate once so the list, unread
   * count and mark-read update all resolve identity identically. `alias` is
   * 'n.' for the select queries and '' for the raw update builder.
   */
  private identityCondition(
    identity: InboxIdentity,
    alias: string,
  ): { sql: string; params: Record<string, unknown> } | null {
    const customerId = String(identity.customerId ?? '').trim();
    const deviceId = String(identity.deviceId ?? '').trim();
    if (!customerId && !deviceId) return null;

    const parts: string[] = [];
    const params: Record<string, unknown> = {};
    if (customerId) {
      parts.push(`${alias}customerId = :customerId`);
      params.customerId = customerId;
    }
    if (deviceId) {
      parts.push(`(${alias}customerId IS NULL AND ${alias}deviceId = :deviceId)`);
      params.deviceId = deviceId;
    }
    return { sql: `(${parts.join(' OR ')})`, params };
  }

  async list(identity: InboxIdentity, page = 1, limit = 20): Promise<{ notifications: any[]; total: number; unreadCount: number }> {
    const safePage = Math.max(1, Number(page) || 1);
    const safeLimit = Math.max(1, Math.min(50, Number(limit) || 20));

    const condition = this.identityCondition(identity, 'n.');
    if (!condition) return { notifications: [], total: 0, unreadCount: 0 };

    const listQb = this.inboxRepo
      .createQueryBuilder('n')
      .where(condition.sql, condition.params)
      .orderBy('n.createdAt', 'DESC');
    const [rows, total] = await listQb.skip((safePage - 1) * safeLimit).take(safeLimit).getManyAndCount();

    const unreadCount = await this.inboxRepo
      .createQueryBuilder('n')
      .where(condition.sql, condition.params)
      .andWhere('n.isRead = :read', { read: false })
      .getCount();

    return {
      notifications: rows.map((row) => ({
        id: row.id,
        title: row.title,
        body: row.body,
        type: row.type,
        isRead: row.isRead,
        createdAt: row.createdAt ? new Date(row.createdAt).toISOString() : '',
        readAt: row.readAt ? new Date(row.readAt).toISOString() : '',
        // Was stored but never returned, so the app could not deep-link.
        dataJson: row.dataJson ?? '',
        propertyId: row.propertyId ?? '',
        imageUrl: row.imageUrl ?? '',
        deepLink: row.deepLink ?? '',
      })),
      total,
      unreadCount,
    };
  }

  async unreadCount(identity: InboxIdentity): Promise<number> {
    const customerId = String(identity.customerId ?? '').trim();
    const deviceId = String(identity.deviceId ?? '').trim();
    const key = `${UNREAD_CACHE_PREFIX}${customerId || 'anon'}:${deviceId || 'none'}`;

    if (this.redis) {
      try {
        const cached = await this.redis.get(key);
        if (cached != null) return Number(cached) || 0;
      } catch {
        /* fall through to a live count */
      }
    }

    const condition = this.identityCondition(identity, 'n.');
    if (!condition) return 0;

    const count = await this.inboxRepo
      .createQueryBuilder('n')
      .where(condition.sql, condition.params)
      .andWhere('n.isRead = :read', { read: false })
      .getCount();

    if (this.redis) {
      await this.redis.set(key, String(count), 'EX', UNREAD_CACHE_SECONDS).catch(() => undefined);
    }
    return count;
  }

  private invalidateUnreadCache(identity: InboxIdentity): void {
    if (!this.redis) return;
    const customerId = String(identity.customerId ?? '').trim();
    const deviceId = String(identity.deviceId ?? '').trim();
    this.redis
      .del(`${UNREAD_CACHE_PREFIX}${customerId || 'anon'}:${deviceId || 'none'}`)
      .catch(() => undefined);
  }

  /** Marks read and returns how many rows actually changed. */
  async markRead(identity: InboxIdentity, opts: { ids?: (string | number)[]; all?: boolean }): Promise<{ updated: number }> {
    const condition = this.identityCondition(identity, '');
    if (!condition) return { updated: 0 };

    const ids = (opts.ids ?? []).map((id) => String(id)).filter(Boolean);
    if (!opts.all && !ids.length) return { updated: 0 };

    const qb = this.inboxRepo
      .createQueryBuilder()
      .update(CustomerNotificationEntity)
      .set({ isRead: true, readAt: new Date() })
      .where('isRead = :read', { read: false })
      .andWhere(condition.sql, condition.params);

    if (!opts.all) qb.andWhere('id IN (:...ids)', { ids });

    const result = await qb.execute();
    this.invalidateUnreadCache(identity);
    return { updated: Number(result.affected ?? 0) };
  }

  private parseData(raw?: string | null): Record<string, unknown> {
    if (!raw) return {};
    try {
      const parsed = JSON.parse(raw) as unknown;
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  }

  async create(dto: {
    customerId?: string | null;
    deviceId?: string | null;
    title: string;
    body: string;
    type?: string;
    dataJson?: string | null;
  }): Promise<{ success: boolean; id?: string; message: string }> {
    const customerId = String(dto.customerId ?? '').trim() || null;
    const deviceId = String(dto.deviceId ?? '').trim() || null;
    if (!customerId && !deviceId) {
      return { success: false, message: 'customerId or deviceId is required' };
    }

    const data = this.parseData(dto.dataJson);
    const propertyId = String(data.propertyId ?? '').trim() || null;
    const imageUrl = String(data.imageUrl ?? '').trim() || null;
    const deepLink = String(data.deepLink ?? '').trim() || (propertyId ? `zcanopy://property/${propertyId}` : null);

    const saved = await this.inboxRepo.save(
      this.inboxRepo.create({
        customerId,
        // Keep the device too: it makes a row traceable back to the handset it
        // was pushed to. Visibility is still driven by customerId, so an
        // anonymous device row remains unreadable once claimed by an account.
        deviceId,
        title: dto.title,
        body: dto.body,
        type: dto.type || 'general',
        dataJson: dto.dataJson ?? null,
        propertyId,
        imageUrl,
        deepLink,
        isRead: false,
      }),
    );

    this.invalidateUnreadCache({ customerId, deviceId });
    return { success: true, id: saved.id, message: 'Notification created' };
  }

  /** Moves a guest's unread inbox onto their account after they sign in. */
  async claimDeviceRows(deviceId: string, customerId: string): Promise<number> {
    const device = String(deviceId ?? '').trim();
    const customer = String(customerId ?? '').trim();
    if (!device || !customer) return 0;
    const result = await this.inboxRepo
      .createQueryBuilder()
      .update(CustomerNotificationEntity)
      .set({ customerId: customer })
      .where('deviceId = :device', { device })
      .andWhere('customerId IS NULL')
      .execute();
    this.invalidateUnreadCache({ customerId: customer, deviceId: device });
    return Number(result.affected ?? 0);
  }

  // ------------------------------------------------------------ push tokens

  async saveToken(dto: {
    token: string;
    deviceId?: string | null;
    customerId?: string | null;
    platform?: string | null;
  }): Promise<{ success: boolean; message: string }> {
    const token = String(dto.token ?? '').trim();
    if (!token) return { success: false, message: 'token is required' };

    const deviceId = String(dto.deviceId ?? '').trim() || null;
    const customerId = String(dto.customerId ?? '').trim() || null;
    const platform = normalizePlatform(dto.platform);

    const existing = await this.tokenRepo.findOne({ where: { token } });
    if (existing) {
      existing.deviceId = deviceId ?? existing.deviceId;
      // A token that signs in is promoted from device scope to account scope.
      if (customerId) existing.customerId = customerId;
      existing.platform = platform;
      existing.isActive = true;
      existing.lastUsedAt = new Date();
      existing.lastError = '';
      await this.tokenRepo.save(existing);
      return { success: true, message: 'Push token updated' };
    }

    await this.tokenRepo.save(this.tokenRepo.create({ token, deviceId, customerId, platform, isActive: true, lastUsedAt: new Date() }));
    return { success: true, message: 'Push token registered' };
  }

  async deactivateTokens(tokens: string[], reason: string): Promise<number> {
    const list = tokens.map((token) => String(token ?? '').trim()).filter(Boolean);
    if (!list.length) return 0;
    const result = await this.tokenRepo.update({ token: In(list) }, { isActive: false, lastError: reason.slice(0, 500) });
    return Number(result.affected ?? 0);
  }

  /**
   * Devices (and push registrations) for one customer, for the admin activity
   * tree. Full tokens are never returned — a prefix is enough to recognise a
   * handset and the value of a leaked token is the ability to push to it.
   */
  async listDevices(customerId: string): Promise<{
    devices: Array<{
      deviceId: string;
      platform: string;
      tokenPrefix: string;
      isActive: boolean;
      activeTokens: number;
      lastUsedAt: string;
      createdAt: string;
    }>;
    totalTokens: number;
    activeTokens: number;
  }> {
    const id = String(customerId ?? '').trim();
    if (!id) return { devices: [], totalTokens: 0, activeTokens: 0 };

    const rows = await this.tokenRepo
      .find({
        where: { customerId: id },
        order: { updatedAt: 'DESC' },
        take: 100,
      })
      .catch(() => [] as CustomerDeviceTokenEntity[]);

    const devices = rows.map((row) => ({
      deviceId: row.deviceId || 'unattributed',
      platform: row.platform || 'android',
      tokenPrefix: `${String(row.token).slice(0, 12)}…`,
      isActive: Boolean(row.isActive),
      activeTokens: row.isActive ? 1 : 0,
      lastUsedAt: row.lastUsedAt ? new Date(row.lastUsedAt).toISOString() : '',
      createdAt: row.createdAt ? new Date(row.createdAt).toISOString() : '',
    }));

    return {
      devices,
      totalTokens: rows.length,
      activeTokens: rows.filter((row) => row.isActive).length,
    };
  }

  /**
   * Raw active tokens for one identity. Internal gRPC only (never exposed over
   * the HTTP gateway): the broadcast dispatcher needs the values to push, while
   * the admin UI gets prefixes from listDevices() instead.
   */
  async pushTokens(identity: InboxIdentity): Promise<string[]> {
    const rows = await this.targets(identity);
    return [...new Set(rows.map((row) => String(row.token || '').trim()).filter(Boolean))];
  }

  /** Active push tokens grouped by customer, for the admin customer list. */
  async pushCountsByCustomer(customerIds: readonly string[]): Promise<Map<string, number>> {
    const ids = [...new Set(customerIds.map((id) => String(id ?? '').trim()).filter(Boolean))];
    if (!ids.length) return new Map();

    const rows = await this.tokenRepo
      .createQueryBuilder('token')
      .select('token.customerId', 'customerId')
      .addSelect('COUNT(*)', 'count')
      .where('token.customerId IN (:...ids)', { ids })
      .andWhere('token.isActive = :active', { active: true })
      .groupBy('token.customerId')
      .getRawMany<{ customerId: string; count: string }>()
      .catch(() => [] as Array<{ customerId: string; count: string }>);

    return new Map(rows.map((row) => [String(row.customerId), Number(row.count ?? 0)]));
  }

  async targets(identity: InboxIdentity): Promise<CustomerDeviceTokenEntity[]> {
    const customerId = String(identity.customerId ?? '').trim();
    const deviceId = String(identity.deviceId ?? '').trim();
    if (!customerId && !deviceId) return [];

    const qb = this.tokenRepo.createQueryBuilder('token').where('token.isActive = :active', { active: true });
    qb.andWhere(
      new Brackets((sub) => {
        let any = false;
        if (customerId) {
          sub.where('token.customerId = :customerId', { customerId });
          any = true;
        }
        if (deviceId) {
          sub[any ? 'orWhere' : 'where']('(token.customerId IS NULL AND token.deviceId = :deviceId)', { deviceId });
        }
      }),
    );
    return qb.take(20).getMany();
  }

  /**
   * Single entry point for a match alert: inbox row + device push.
   *
   * The two channels are independent. A dead inbox table must not stop the push
   * (the customer still sees the alert on their device), and a push outage — no
   * tokens, Redis down, Firebase misconfigured — must not stop the row being
   * written, because it is what the notification centre shows when they next
   * open the app. Each failure is logged and reported per channel.
   */
  async deliverMatchAlert(
    dto: DeliverMatchAlertDto,
  ): Promise<{ success: boolean; inbox: boolean; push: boolean; message: string; channelsJson: string }> {
    const subject = `match-alert ${dto.requestId || dto.customerId || dto.deviceId || 'unknown'}`;
    let inboxId = '';
    let tokenCount = 0;

    const report = await runChannels(this.logger, subject, {
      inbox: async () => {
        const created = await this.create({
          customerId: dto.customerId || null,
          deviceId: dto.deviceId || null,
          title: dto.title,
          body: dto.body,
          type: dto.type || 'property_match',
          dataJson: dto.dataJson,
        });
        if (!created.success) return { success: false, message: created.message };
        inboxId = created.id || '';
        return { success: true, message: `inbox row ${inboxId}` };
      },

      push: async () => {
        const rows = await this.targets({ customerId: dto.customerId, deviceId: dto.deviceId });
        const tokens = [...new Set(rows.map((row) => row.token))];
        tokenCount = tokens.length;
        if (!tokens.length) return { success: false, message: 'no active push tokens for this identity' };

        const data = this.parseData(dto.dataJson);
        // Wait for the publish: emit() reports errors only to subscribers, so a
        // dead Redis or an unsubscribed pattern used to look like a sent push.
        await lastValueFrom(
          this.notificationClient
            .emit('send_fcm_notification', {
              requestId: dto.requestId || inboxId,
              tokens,
              title: dto.title,
              body: dto.body,
              imageUrl: dto.imageUrl || String(data.imageUrl ?? ''),
              badge: dto.badge ?? 1,
              data: {
                type: dto.type || 'property_match',
                propertyId: String(data.propertyId ?? dto.propertyId ?? ''),
                deepLink: String(data.deepLink ?? ''),
                alertId: String(dto.requestId ?? ''),
              },
            })
            .pipe(timeout(5000)),
          { defaultValue: undefined },
        );

        // Housekeeping only: a failure here must not mark a sent push as failed.
        await this.tokenRepo
          .update({ token: In(tokens) }, { lastUsedAt: new Date() })
          .catch((err: Error) => this.logger.debug(`lastUsedAt stamp skipped: ${err.message}`));

        return { success: true, message: `push queued for ${tokens.length} device(s)` };
      },
    });

    const inboxOk = Boolean(report.outcomes.inbox?.ok);
    const pushOk = Boolean(report.outcomes.push?.ok);

    return {
      success: report.anyOk,
      inbox: inboxOk,
      push: pushOk,
      message: report.anyOk
        ? `delivered via ${[inboxOk && 'inbox', pushOk && `push(${tokenCount})`].filter(Boolean).join(' + ')}`
        : `every channel failed: ${report.outcomes.inbox?.detail || report.outcomes.push?.detail || 'unknown'}`,
      channelsJson: JSON.stringify(report.outcomes),
    };
  }
}
