import { Entity, PrimaryGeneratedColumn, Column, CreateDateColumn, ManyToOne, Index } from 'typeorm';
import { CustomerEntity } from './customer.entity';

/**
 * The customer in-app inbox.
 *
 * A row belongs to either a signed-in customer or an anonymous device:
 * `customerId` is null while the visitor has not signed in, and `deviceId`
 * carries the identity instead. When the device is later linked to an account
 * (`LinkDeviceToCustomer`), pending rows are claimed so nothing a guest earned
 * is lost on sign-in.
 */
@Index(['customerId', 'createdAt'])
@Index(['deviceId', 'createdAt'])
@Index(['customerId', 'isRead'])
@Entity('customer_notifications')
export class CustomerNotificationEntity {
  @PrimaryGeneratedColumn()
  id!: string;

  @Column()
  title!: string;

  @Column('text')
  body!: string;

  @Column({ default: 'general' })
  type!: string;

  @Column({ default: false })
  isRead!: boolean;

  /**
   * JSON payload rendered by the app: propertyId, imageUrl, deepLink, score…
   * Previously stored but never returned to the client.
   */
  @Column({ type: 'text', nullable: true })
  dataJson!: string | null;

  /** Convenience copy of dataJson.propertyId for querying and thumbnails. */
  @Column({ type: 'text', nullable: true })
  propertyId!: string | null;

  @Column({ type: 'text', nullable: true })
  imageUrl!: string | null;

  @Column({ type: 'text', nullable: true })
  deepLink!: string | null;

  @Column({ type: 'timestamptz', nullable: true })
  readAt!: Date | null;

  @CreateDateColumn()
  createdAt!: Date;

  @ManyToOne(() => CustomerEntity, (customer) => customer.notifications, { onDelete: 'CASCADE', nullable: true })
  customer!: CustomerEntity | null;

  /** Null for anonymous (device scoped) notifications. */
  @Column({ type: 'text', nullable: true })
  customerId!: string | null;

  @Column({ type: 'text', nullable: true })
  deviceId!: string | null;
}
