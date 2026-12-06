import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

export type BroadcastAudience = 'all' | 'customers' | 'brokers' | 'individuals';
export type BroadcastStatus = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';

export const BROADCAST_CHANNELS = ['inbox', 'push', 'email', 'sms'] as const;
export type BroadcastChannel = (typeof BROADCAST_CHANNELS)[number];

/**
 * An admin announcement targeted at a user category (everyone, customers only,
 * brokers only) or at named individuals, dispatched over the channels the admin
 * selected.
 *
 * The row is the work order plus its live roll-up: recipients are queued in
 * pages by the dispatcher rather than expanded inside the create request, so
 * announcing to the whole customer base costs one insert instead of tens of
 * thousands and cannot time out or exhaust the container heap.
 */
@Entity('notification_broadcasts')
@Index(['status', 'createdAt'])
export class NotificationBroadcastEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'text' })
  title!: string;

  @Column({ type: 'text' })
  body!: string;

  @Column({ type: 'text', default: 'announcement' })
  type!: string;

  @Column({ type: 'text', default: 'all' })
  audience!: BroadcastAudience;

  @Column({ type: 'text', default: '[]' })
  channelsJson!: string;

  /** Explicit recipient ids when audience = individuals. */
  @Column({ type: 'text', default: '[]' })
  targetingJson!: string;

  @Column({ type: 'text', default: 'queued' })
  status!: BroadcastStatus;

  @Column({ type: 'int', default: 0 })
  recipientTotal!: number;

  /** True once every recipient has been walked. */
  @Column({ type: 'boolean', default: false })
  expanded!: boolean;

  /**
   * Per-audience expansion cursors. Both streams are paged independently, so an
   * "everyone" broadcast knows when *each* one ran out instead of re-adding the
   * first page forever (which would leave the broadcast stuck in 'running').
   */
  @Column({ type: 'int', default: 0 })
  customerPage!: number;

  @Column({ type: 'int', default: 0 })
  brokerPage!: number;

  @Column({ type: 'boolean', default: false })
  customersDone!: boolean;

  @Column({ type: 'boolean', default: false })
  brokersDone!: boolean;

  @Column({ type: 'int', default: 0 })
  sentCount!: number;

  @Column({ type: 'int', default: 0 })
  failedCount!: number;

  @Column({ type: 'int', default: 0 })
  skippedCount!: number;

  /** Per-channel tallies: {"push":{"sent":4,"failed":1}, ...} */
  @Column({ type: 'text', default: '{}' })
  countersJson!: string;

  @Column({ type: 'boolean', default: false })
  dryRun!: boolean;

  /** Optional deep link appended to the payload so the app can route on tap. */
  @Column({ type: 'text', default: '' })
  deepLink!: string;

  @Column({ type: 'text', default: '' })
  imageUrl!: string;

  @Column({ type: 'text', default: '' })
  createdById!: string;

  @Column({ type: 'text', default: '' })
  createdByEmail!: string;

  @Column({ type: 'timestamptz', nullable: true })
  startedAt!: Date | null;

  @Column({ type: 'timestamptz', nullable: true })
  completedAt!: Date | null;

  @CreateDateColumn()
  createdAt!: Date;

  @UpdateDateColumn()
  updatedAt!: Date;
}
