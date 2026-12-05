import { Entity, PrimaryGeneratedColumn, Column, Index } from 'typeorm';

export type MatchAlertStatus = 'pending' | 'sent' | 'failed' | 'skipped';

/**
 * Queue + audit log for "here are properties that fit the search you did not
 * book". Rows are claimed by the dispatcher with SKIP LOCKED so several pods
 * can drain the same queue without double sending.
 *
 * `identityKey` is `customer:<id>` for signed-in visitors and `device:<id>` for
 * anonymous ones, which is what makes per-identity cooldowns and caps a single
 * indexed lookup.
 */
@Index(['identityKey', 'createdAt'])
@Index(['identityKey', 'propertyId', 'createdAt'])
@Index(['status', 'nextAttemptAt'])
@Entity('match_alerts')
export class MatchAlertEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'text' })
  identityKey!: string;

  @Column({ type: 'text', nullable: true })
  customerId!: string | null;

  @Column({ type: 'text', nullable: true })
  deviceId!: string | null;

  @Column({ type: 'text', default: '' })
  sessionId!: string;

  @Column({ type: 'int', default: 0 })
  searchId!: number;

  @Column({ type: 'text' })
  propertyId!: string;

  @Column({ type: 'text', default: '' })
  propertyTitle!: string;

  @Column({ type: 'text', default: '' })
  imageUrl!: string;

  @Column({ type: 'text', default: '' })
  areaLabel!: string;

  @Column({ type: 'float', default: 0 })
  score!: number;

  @Column({ type: 'text', default: '' })
  reasonText!: string;

  @Column({ type: 'text', default: '' })
  intentSummary!: string;

  @Column({ type: 'text', default: 'pending' })
  status!: MatchAlertStatus;

  @Column({ type: 'int', default: 0 })
  attemptCount!: number;

  @Column({ type: 'timestamptz', default: () => 'NOW()' })
  nextAttemptAt!: Date;

  @Column({ type: 'timestamptz', nullable: true })
  dispatchedAt!: Date | null;

  @Column({ type: 'text', default: '' })
  lastError!: string;

  @Column({ type: 'text', default: '' })
  channelResultsJson!: string;

  @Column({ type: 'timestamptz', default: () => 'NOW()' })
  createdAt!: Date;
}
