import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import Redis from 'ioredis';
import { MatchAlertEntity } from './entity/match-alert.entity';
import { OpportunityAlertEntity } from './entity/opportunity-alert.entity';
import { ScoreAuditService } from './score-audit.service';
import { DemandGapService } from './demand-gap.service';
import { MatchAlertService } from './match-alert.service';
import { OpportunityAlertService } from './opportunity-alert.service';
import { SessionService } from '../activity/session.service';
import { RecommendationSettingsService } from '../matching/settings.service';

const LEASE_KEY = 'jobs:opportunity:lease';

function envNumber(name: string, fallback: number): number {
  const parsed = Number(process.env[name]);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

/**
 * Drives the demand pipeline on a fixed tick:
 *
 *   audit new searches -> roll up demand gaps -> queue alerts -> dispatch
 *
 * Design notes for running this on small containers under load:
 *  - one Redis lease means N replicas still run exactly one pipeline (no
 *    duplicate fan-out), and the lease expires so a crashed pod cannot wedge it
 *  - each step has its own bounded batch, so a spike in searches slows the
 *    pipeline instead of blocking it or exhausting the heap
 *  - a per-tick deadline aborts the pass early; the next tick resumes from the
 *    same queue because every step is claim/idempotent based
 *  - nothing here runs inside a request
 */
@Injectable()
export class OpportunityJob implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(OpportunityJob.name);
  private timer: ReturnType<typeof setInterval> | null = null;
  private redis: Redis | null = null;
  private leaseOwner = `${process.env.HOSTNAME || 'local'}-${Math.random().toString(36).slice(2, 8)}`;
  private running = false;

  constructor(
    private readonly audit: ScoreAuditService,
    private readonly gaps: DemandGapService,
    private readonly matchAlerts: MatchAlertService,
    private readonly opportunityAlerts: OpportunityAlertService,
    private readonly sessions: SessionService,
    private readonly settings: RecommendationSettingsService,
    @InjectRepository(MatchAlertEntity)
    private readonly matchAlertRepo: Repository<MatchAlertEntity>,
    @InjectRepository(OpportunityAlertEntity)
    private readonly opportunityAlertRepo: Repository<OpportunityAlertEntity>,
  ) {}

  async onModuleInit(): Promise<void> {
    if (process.env.OPPORTUNITY_JOBS_ENABLED === 'false') {
      this.logger.log('Opportunity jobs disabled by OPPORTUNITY_JOBS_ENABLED=false');
      return;
    }

    this.redis = new Redis({
      host: process.env.REDIS_HOST || 'localhost',
      port: Number(process.env.REDIS_PORT) || 6379,
      password: process.env.REDIS_PASSWORD || undefined,
      db: Number(process.env.REDIS_DB) || 0,
      connectTimeout: 10_000,
      retryStrategy: (times) => Math.min(times * 500, 5000),
      maxRetriesPerRequest: 3,
    });
    this.redis.on('error', (err: Error) => this.logger.warn(`Job Redis error: ${err.message}`));

    const seconds = envNumber('OPPORTUNITY_TICK_SECONDS', 300);
    // Random start offset stops every replica (and every deploy) from ticking at
    // the same instant.
    const jitter = Math.floor(Math.random() * Math.min(30, seconds)) * 1000;
    this.timer = setInterval(() => {
      this.tick().catch((err: Error) => this.logger.error(`Opportunity tick failed: ${err.message}`));
    }, seconds * 1000);
    setTimeout(() => {
      this.tick().catch((err: Error) => this.logger.error(`Opportunity boot tick failed: ${err.message}`));
    }, jitter + 5000).unref?.();
  }

  async onModuleDestroy(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    if (this.redis) await this.redis.quit().catch(() => undefined);
  }

  private async acquireLease(ttlSeconds: number): Promise<boolean> {
    if (!this.redis) return true;
    try {
      const result = await this.redis.set(LEASE_KEY, this.leaseOwner, 'EX', ttlSeconds, 'NX');
      return result === 'OK';
    } catch {
      // Redis down: still run locally rather than stall the pipeline. The queue
      // claims are SKIP LOCKED, so a double run cannot double-send.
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
      /* lease expires on its own */
    }
  }

  /** Single-flight per process; Redis lease across processes. */
  async tick(opts: { force?: boolean } = {}): Promise<Record<string, unknown>> {
    if (this.running && !opts.force) return { skipped: 'already-running' };
    if (!opts.force && !(await this.acquireLease(envNumber('OPPORTUNITY_LEASE_SECONDS', 280)))) {
      return { skipped: 'leased-by-another-replica' };
    }

    this.running = true;
    const deadline = Date.now() + envNumber('OPPORTUNITY_TICK_BUDGET_MS', 45_000);
    const started = Date.now();
    const summary: Record<string, unknown> = {};

    try {
      const { alerts } = await this.settings.getSettings();

      const closed = await this.sessions.closeIdleSessions().catch(() => 0);
      summary.closedSessions = closed;

      if (alerts.customerMatchesEnabled) {
        summary.matchQueued = await this.within(deadline, () => this.matchAlerts.enqueueForDroppedSessions(), { skipped: 'deadline' });
        summary.matchDispatched = await this.within(deadline, () => this.matchAlerts.dispatchPending(25), { sent: 0, failed: 0 });
      }

      if (alerts.demandAlertsEnabled) {
        summary.audited = await this.within(deadline, () => this.audit.auditPending(), { audited: 0, failed: 0 });
        summary.gaps = await this.within(deadline, () => this.gaps.refresh(), { gaps: 0, qualifying: 0 });
        summary.brokerAlerts = await this.within(deadline, () => this.opportunityAlerts.dispatchDueGaps({ limit: 3 }), {
          gaps: 0,
          alerts: 0,
          sent: 0,
          failed: 0,
        });
      }

      summary.retried = await this.within(deadline, () => this.requeueRetries(), 0);

      // Counts alone told you "failed: 2" without saying why. These carry the
      // distinct reasons recorded in the ledgers, plus the nearest demand groups
      // against the qualification bar, so one run explains itself.
      if (alerts.customerMatchesEnabled) {
        summary.matchFailures = await this.matchAlerts.failureSample(3).catch(() => []);
      }
      if (alerts.demandAlertsEnabled) {
        summary.alertFailures = await this.opportunityAlerts.failureSample(3).catch(() => []);
      }

      summary.elapsedMs = Date.now() - started;
      if (Object.keys(summary).length > 2) this.logger.log(`Tick ${JSON.stringify(summary)}`);
      return summary;
    } finally {
      this.running = false;
      if (!opts.force) await this.releaseLease();
    }
  }

  /** Only start a step if there is time budget left for it. */
  private async within<T>(
    deadline: number,
    fn: () => Promise<T>,
    fallback: Partial<T> | Record<string, unknown>,
  ): Promise<Partial<T> | Record<string, unknown>> {
    if (Date.now() >= deadline) return fallback;
    return fn().catch((err: Error) => {
      this.logger.warn(`Tick step failed: ${err.message}`);
      return fallback;
    });
  }

  /**
   * Alerts that exhausted their dispatch attempts stay 'failed' unless an
   * operator re-queues them; this re-opens the ones that simply timed out so a
   * transient gRPC blip does not drop the notification forever.
   */
  private async requeueRetries(): Promise<number> {
    const cutoff = new Date(Date.now() - 15 * 60_000);
    const match = await this.matchAlertRepo
      .createQueryBuilder()
      .update(MatchAlertEntity)
      .set({ status: 'pending', nextAttemptAt: new Date() })
      .where("status = 'processing'")
      .andWhere('"attemptCount" < 5')
      .andWhere('"nextAttemptAt" < :cutoff', { cutoff })
      .execute();
    const opportunity = await this.opportunityAlertRepo
      .createQueryBuilder()
      .update(OpportunityAlertEntity)
      .set({ status: 'pending', nextAttemptAt: new Date() })
      .where("status = 'processing'")
      .andWhere('"attemptCount" < 5')
      .andWhere('"nextAttemptAt" < :cutoff', { cutoff })
      .execute();
    return Number(match.affected ?? 0) + Number(opportunity.affected ?? 0);
  }
}
