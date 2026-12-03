import { Column, Entity, Index, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';

@Index(['customerId'], { unique: true })
@Entity('recommendation_profiles')
export class RecommendationProfileEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column()
  customerId!: string;

  @Column({ default: '' })
  templateKey!: string;

  @Column({ default: 'onboarding' })
  source!: string;

  @UpdateDateColumn({ type: 'timestamp' })
  updatedAt!: Date;
}
