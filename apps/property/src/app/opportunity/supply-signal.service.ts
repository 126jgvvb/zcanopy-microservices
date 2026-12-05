import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import Redis from 'ioredis';
import { MatchAlertService } from './match-alert.service';

/**
 * Near real-time half of the customer flow: when a broker publishes a listing,
 * score it against outstanding unconverted demand immediately instead of waiting
 * for the next tick. Coalesced per property so a burst of uploads (or several
 * replicas hearing the same event) scores once.
 */
@Injectable()
export class SupplySignalService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(SupplySignalService.name);
  private subscriber: Redis | null = null;
  private readonly pending = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(private readonly matchAlerts: MatchAlertService) {}

  async onModuleInit(): Promise<void> {
    if (process.env.OPPORTUNITY_JOBS_ENABLED === 'false') return;

    this.subscriber = new Redis({
      host: process.env.REDIS_HOST || 'localhost',
      port: Number(process.env.REDIS_PORT) || 6379,
      password: process.env.REDIS_PASSWORD || undefined,
      db: Number(process.env.REDIS_DB) || 0,
      connectTimeout: 10_000,
      retryStrategy: (times) => Math.min(times * 500, 5000),
      maxRetriesPerRequest: 3,
    });

    this.subscriber.on('error', (err: Error) => this.logger.warn(`Supply Redis error: ${err.message}`));
    this.subscriber.subscribe('broker_property_created', (err) => {
      if (err) this.logger.error(`Failed to subscribe to broker_property_created: ${err.message}`);
    });
    this.subscriber.on('message', (channel, message) => {
      if (channel !== 'broker_property_created') return;
      try {
        const raw = JSON.parse(message) as Record<string, unknown>;
        const data = (raw.data ?? raw) as Record<string, unknown>;
        const propertyId = String(data.propertyId ?? data.id ?? '').trim();
        if (propertyId) this.coalesce(propertyId);
      } catch (err) {
        this.logger.warn(`Unparseable broker_property_created payload: ${(err as Error).message}`);
      }
    });
  }

  async onModuleDestroy(): Promise<void> {
    for (const timer of this.pending.values()) clearTimeout(timer);
    this.pending.clear();
    if (this.subscriber) await this.subscriber.quit().catch(() => undefined);
  }

  private coalesce(propertyId: string): void {
    if (this.pending.has(propertyId)) return;
    const delay = Math.max(1000, Number(process.env.SUPPLY_SIGNAL_DEBOUNCE_MS) || 20_000);
    const timer = setTimeout(() => {
      this.pending.delete(propertyId);
      this.matchAlerts
        .enqueueForNewSupply(propertyId)
        .then((count) => {
          if (count) this.logger.log(`New listing ${propertyId} matched ${count} outstanding demand(s)`);
        })
        .catch((err: Error) => this.logger.warn(`Supply signal failed for ${propertyId}: ${err.message}`));
    }, delay);
    timer.unref?.();
    this.pending.set(propertyId, timer);
  }
}
