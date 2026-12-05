import { Entity, PrimaryGeneratedColumn, Column, Index } from 'typeorm';

/**
 * Append-only behavioural log. One row per meaningful user action inside a
 * session. Searches, views and bookings already have their own tables — this is
 * the ordered timeline that ties them together and records the stages that had
 * no table at all (result click, contact, booking started).
 */
@Index(['sessionId', 'createdAt'])
@Index(['deviceId', 'createdAt'])
@Index(['customerId', 'createdAt'])
@Index(['stage', 'createdAt'])
@Index(['propertyId', 'createdAt'])
@Entity('funnel_events')
export class FunnelEventEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'text', nullable: true })
  sessionId!: string | null;

  @Column({ type: 'text', nullable: true })
  deviceId!: string | null;

  @Column({ type: 'text', nullable: true })
  customerId!: string | null;

  @Column({ type: 'text' })
  stage!: string;

  @Column({ type: 'text', nullable: true })
  propertyId!: string | null;

  @Column({ type: 'int', nullable: true })
  searchId!: number | null;

  /** Recommendation score of the listing this event refers to, when known. */
  @Column({ type: 'float', nullable: true })
  score!: number | null;

  /** Position of the listing in the result set the user was looking at. */
  @Column({ type: 'int', nullable: true })
  rank!: number | null;

  @Column({ type: 'text', default: '' })
  metadataJson!: string;

  @Column({ type: 'timestamptz', default: () => 'NOW()' })
  createdAt!: Date;
}
