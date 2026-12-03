import { Column, Entity, PrimaryColumn, UpdateDateColumn } from 'typeorm';

@Entity('recommendation_settings')
export class RecommendationSettingEntity {
  @PrimaryColumn()
  key!: string;

  @Column({ type: 'text', default: '{}' })
  valueJson!: string;

  @UpdateDateColumn({ type: 'timestamp' })
  updatedAt!: Date;
}
