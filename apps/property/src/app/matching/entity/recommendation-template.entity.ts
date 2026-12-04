import { Column, CreateDateColumn, Entity, PrimaryColumn, UpdateDateColumn } from 'typeorm';

@Entity('recommendation_templates')
export class RecommendationTemplateEntity {
  @PrimaryColumn()
  key!: string;

  @Column({ default: '' })
  name!: string;

  @Column({ default: '' })
  category!: string;

  @Column({ default: '' })
  description!: string;

  @Column({ default: true })
  active!: boolean;

  @Column({ default: 0 })
  sortOrder!: number;

  @Column({ type: 'text', default: '{}' })
  payloadJson!: string;

  @CreateDateColumn({ type: 'timestamp' })
  createdAt!: Date;

  @UpdateDateColumn({ type: 'timestamp' })
  updatedAt!: Date;
}
