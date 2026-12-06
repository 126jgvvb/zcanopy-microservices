import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

export type RecipientStatus = 'pending' | 'processing' | 'sent' | 'partial' | 'failed' | 'skipped';

/**
 * One row per (broadcast, recipient). This is the queue the dispatcher drains
 * with `FOR UPDATE SKIP LOCKED`, the per-channel audit trail, and the retry
 * ledger — so a broadcast can be cancelled mid-flight, retried after a provider
 * outage, and reported accurately without re-sending to anyone already reached.
 */
@Index(['broadcastId', 'recipientKey'], { unique: true })
@Index(['broadcastId', 'status'])
@Index(['status', 'nextAttemptAt'])
@Entity('notification_recipients')
export class NotificationRecipientEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'text' })
  broadcastId!: string;

  @Column({ type: 'text', default: 'customer' })
  recipientType!: 'customer' | 'broker';

  /** `customer:<id>` or `broker:<code>` — the dedupe key within a broadcast. */
  @Column({ type: 'text' })
  recipientKey!: string;

  @Column({ type: 'text', nullable: true })
  customerId!: string | null;

  @Column({ type: 'text', nullable: true })
  brokerCode!: string | null;

  @Column({ type: 'text', default: '' })
  name!: string;

  @Column({ type: 'text', default: '' })
  email!: string;

  @Column({ type: 'text', default: '' })
  phone!: string;

  @Column({ type: 'text', default: 'pending' })
  status!: RecipientStatus;

  @Column({ type: 'int', default: 0 })
  attemptCount!: number;

  @Column({ type: 'timestamptz', default: () => 'NOW()' })
  nextAttemptAt!: Date;

  @Column({ type: 'timestamptz', nullable: true })
  dispatchedAt!: Date | null;

  @Column({ type: 'text', default: '' })
  lastError!: string;

  @Column({ type: 'text', default: '{}' })
  channelsJson!: string;

  @CreateDateColumn()
  createdAt!: Date;

  @UpdateDateColumn()
  updatedAt!: Date;
}
