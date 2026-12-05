import { Entity, PrimaryGeneratedColumn, Column, Index, CreateDateColumn, UpdateDateColumn } from 'typeorm';

export type PushPlatform = 'android' | 'ios' | 'web';

/**
 * Push registrations for the customer app. A device is stored whether or not it
 * is signed in (`customerId` null while anonymous), so a guest who browses and
 * leaves can still be reached after they sign up on the same handset.
 *
 * `token` is unique because the same physical token must not be counted twice
 * when a customer logs in on several accounts.
 */
@Index(['customerId', 'isActive'])
@Index(['deviceId', 'isActive'])
@Entity('customer_device_tokens')
export class CustomerDeviceTokenEntity {
  @PrimaryGeneratedColumn()
  id!: string;

  @Column({ type: 'text', unique: true })
  token!: string;

  @Column({ type: 'text', nullable: true })
  customerId!: string | null;

  @Column({ type: 'text', nullable: true })
  deviceId!: string | null;

  @Column({ type: 'text', default: 'android' })
  platform!: PushPlatform;

  @Column({ default: true })
  isActive!: boolean;

  @Column({ type: 'text', default: '' })
  lastError!: string;

  @Column({ type: 'timestamptz', nullable: true })
  lastUsedAt!: Date | null;

  @CreateDateColumn()
  createdAt!: Date;

  @UpdateDateColumn()
  updatedAt!: Date;
}
