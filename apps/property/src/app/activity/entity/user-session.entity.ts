import { Entity, PrimaryGeneratedColumn, Column, Index } from 'typeorm';

/**
 * Ordered funnel stages. `stageReached` on a session is the highest stage the
 * device got to, so "where did the user stop" is a single column read.
 */
export const FUNNEL_STAGES = [
  'session_start',
  'search',
  'result_click',
  'details_view',
  'favorite',
  'contact',
  'booking_started',
  'booking_completed',
] as const;

export type FunnelStage = (typeof FUNNEL_STAGES)[number];

export const FUNNEL_STAGE_RANK: Record<string, number> = FUNNEL_STAGES.reduce(
  (acc, stage, index) => {
    acc[stage] = index;
    return acc;
  },
  {} as Record<string, number>,
);

export function isFunnelStage(value: unknown): value is FunnelStage {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(FUNNEL_STAGE_RANK, value);
}

@Index(['deviceId', 'lastSeenAt'])
@Index(['customerId', 'lastSeenAt'])
@Index(['stageReached', 'lastSeenAt'])
@Index(['converted', 'lastSeenAt'])
@Entity('user_sessions')
export class UserSessionEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'text', nullable: true })
  deviceId!: string | null;

  /** NULL while the visitor is anonymous, back-filled when they sign in. */
  @Column({ type: 'text', nullable: true })
  customerId!: string | null;

  @Column({ type: 'text', default: '' })
  templateKey!: string;

  @Column({ type: 'text', default: '' })
  city!: string;

  @Column({ type: 'text', default: '' })
  area!: string;

  @Column({ type: 'text', default: 'session_start' })
  stageReached!: string;

  @Column({ type: 'int', default: 0 })
  searchCount!: number;

  @Column({ type: 'int', default: 0 })
  clickCount!: number;

  @Column({ type: 'int', default: 0 })
  viewCount!: number;

  @Column({ type: 'int', default: 0 })
  contactCount!: number;

  @Column({ type: 'boolean', default: false })
  converted!: boolean;

  @Column({ type: 'text', nullable: true })
  bookingPropertyId!: string | null;

  /** Dominant intent snapshot so alert jobs do not have to re-derive it. */
  @Column({ type: 'text', default: '' })
  intentJson!: string;

  @Column({ type: 'timestamptz', default: () => 'NOW()' })
  startedAt!: Date;

  @Column({ type: 'timestamptz', default: () => 'NOW()' })
  lastSeenAt!: Date;

  @Column({ type: 'timestamptz', nullable: true })
  endedAt!: Date | null;
}
