import { Entity, PrimaryGeneratedColumn, Column, Index, UpdateDateColumn } from 'typeorm';

export type GapSeverity = 'hard' | 'soft';
export type GapStatus = 'open' | 'alerted' | 'expired';

/**
 * Aggregated unmet demand: "N distinct searches in area A wanted property type T
 * at price band P and the results were mostly weak".
 *
 *  - hard = even the single best result scored below the threshold (supply gap)
 *  - soft = most results scored below it (supply is mispriced or mismatched)
 *
 * Rows hold aggregate counts only — never a customer id, name or phone.
 */
@Index(['areaKey', 'severity'], { unique: true })
@Index(['status', 'lastSeenAt'])
@Index(['severity', 'searchCount'])
@Index(['district', 'subCounty'])
@Entity('demand_gaps')
export class DemandGapEntity {
  @PrimaryGeneratedColumn()
  id!: number;

  /** Canonical grouping key: area | type | listingKind | price band. */
  @Column({ type: 'text' })
  areaKey!: string;

  @Column({ type: 'text', default: '' })
  areaLabel!: string;

  @Column({ type: 'text', default: '' })
  subCounty!: string;

  @Column({ type: 'text', default: '' })
  district!: string;

  @Column({ type: 'text', default: '' })
  city!: string;

  @Column({ type: 'text', default: '' })
  propertyType!: string;

  @Column({ type: 'text', default: 'rent' })
  listingKind!: string;

  @Column({ type: 'int', default: 0 })
  minPrice!: number;

  @Column({ type: 'int', default: 0 })
  maxPrice!: number;

  @Column({ type: 'int', default: 0 })
  bedrooms!: number;

  @Column({ type: 'text', default: 'soft' })
  severity!: GapSeverity;

  @Column({ type: 'int', default: 0 })
  searchCount!: number;

  @Column({ type: 'int', default: 0 })
  deviceCount!: number;

  @Column({ type: 'int', default: 0 })
  sessionCount!: number;

  @Column({ type: 'float', default: 0 })
  bestScore!: number;

  @Column({ type: 'float', default: 0 })
  medianScore!: number;

  @Column({ type: 'float', default: 0 })
  weakRatio!: number;

  @Column({ type: 'float', default: 0 })
  demandScore!: number;

  @Column({ type: 'text', default: '' })
  sampleQuery!: string;

  @Column({ type: 'text', default: 'open' })
  status!: GapStatus;

  @Column({ type: 'int', default: 0 })
  alertCount!: number;

  @Column({ type: 'int', default: 0 })
  notifiedBrokerCount!: number;

  @Column({ type: 'timestamptz', default: () => 'NOW()' })
  firstSeenAt!: Date;

  @Column({ type: 'timestamptz', default: () => 'NOW()' })
  lastSeenAt!: Date;

  @Column({ type: 'timestamptz', nullable: true })
  alertedAt!: Date | null;

  @UpdateDateColumn()
  updatedAt!: Date;
}
