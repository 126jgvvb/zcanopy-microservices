import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';

@Index(['customerId'])
@Entity('device_identities')
export class DeviceIdentityEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ unique: true })
  deviceId!: string;

  @Column({ type: 'text', nullable: true })
  customerId!: string | null;

  @Column({ type: 'text', nullable: true })
  templateKey!: string | null;

  @Column({ type: 'timestamp', nullable: true })
  linkedAt!: Date | null;

  @CreateDateColumn({ type: 'timestamp' })
  firstSeenAt!: Date;

  @UpdateDateColumn({ type: 'timestamp' })
  lastSeenAt!: Date;
}
