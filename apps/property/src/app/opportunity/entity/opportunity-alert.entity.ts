import { Entity, PrimaryGeneratedColumn, Column, Index } from 'typeorm';

export type OpportunityAlertStatus = 'pending' | 'sent' | 'failed' | 'skipped';

/**
 * One row per (demand gap, broker) alert. Doubles as the dispatch queue, the
 * dedupe ledger across alert cycles and the broker-facing "demand opportunities"
 * list, so a broker can see every opportunity signal they were sent.
 *
 * The payload only ever holds aggregate demand numbers — see
 * `OpportunityAlertService.buildPayload`, which is covered by a test asserting
 * no customer identity fields can leak into it.
 */
@Index(['demandGapId', 'brokerCode'], { unique: true })
@Index(['brokerCode', 'createdAt'])
@Index(['status', 'nextAttemptAt'])
@Entity('opportunity_alerts')
export class OpportunityAlertEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'int' })
  demandGapId!: number;

  @Column({ type: 'text' })
  brokerCode!: string;

  @Column({ type: 'text', default: '' })
  brokerName!: string;

  @Column({ type: 'text', default: '' })
  brokerEmail!: string;

  @Column({ type: 'text', default: 'soft' })
  severity!: string;

  @Column({ type: 'text', default: '' })
  areaLabel!: string;

  @Column({ type: 'text', default: '' })
  propertyType!: string;

  @Column({ type: 'text', default: 'rent' })
  listingKind!: string;

  @Column({ type: 'int', default: 0 })
  demandCount!: number;

  @Column({ type: 'int', default: 0 })
  matchingInventoryCount!: number;

  /** How close the broker's existing inventory is to what was searched for. */
  @Column({ type: 'float', default: 0 })
  fitScore!: number;

  @Column({ type: 'float', default: 0 })
  brokerRating!: number;

  @Column({ type: 'text', default: '' })
  payloadJson!: string;

  @Column({ type: 'text', default: 'pending' })
  status!: OpportunityAlertStatus;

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
