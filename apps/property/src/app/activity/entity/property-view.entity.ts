import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

@Index(['customerId', 'createdAt'])
@Index(['deviceId', 'createdAt'])
@Index(['propertyId', 'createdAt'])
@Entity('property_view_history')
export class PropertyViewEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'text', nullable: true })
  customerId!: string | null;

  @Column({ type: 'text', nullable: true })
  deviceId!: string | null;

  @Column()
  propertyId!: string;

  @Column({ default: '' })
  source!: string;

  @Column({ default: '' })
  title!: string;

  @Column({ default: '' })
  propertyType!: string;

  @Column({ default: 'rent' })
  listingKind!: string;

  @Column({ default: '' })
  location!: string;

  @Column({ type: 'text', nullable: true })
  subCounty!: string | null;

  @Column({ type: 'text', nullable: true })
  district!: string | null;

  @Column({ type: 'float', nullable: true })
  lat!: number | null;

  @Column({ type: 'float', nullable: true })
  lng!: number | null;

  @Column({ type: 'int', nullable: true })
  bedrooms!: number | null;

  @Column({ type: 'int', nullable: true })
  bathrooms!: number | null;

  @Column({ type: 'text', nullable: true })
  measurement!: string | null;

  @Column({ type: 'float', nullable: true })
  areaSqm!: number | null;

  @Column({ type: 'int', nullable: true })
  price!: number | null;

  @CreateDateColumn({ type: 'timestamp' })
  createdAt!: Date;
}
