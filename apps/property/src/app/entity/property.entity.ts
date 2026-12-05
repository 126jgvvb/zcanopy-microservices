import {Entity,Column,Index,PrimaryColumn} from 'typeorm';

export interface GeoSpatialField {
  lat: number;
  lng: number;
}

export interface AllowedViewer {
  customerId?: string;
  customerPhone: string;
  customerName: string;
  transactionCode: string;
  amount: number;
  transactionId: string;
  date: string;
  customerEmail?: string;
  reason?: string;
  status?: string;
  bookingCode?: string;

  /* ---- Booking fund escrow ---- */
  /** Countdown active (defaults to true for new bookings). */
  escrowEnabled?: boolean;
  /** Timeframe in days set by the customer. */
  escrowDays?: number;
  /**
   * Testing helper: when set, the countdown ends this many minutes from now
   * instead of `escrowDays` days. Lets the countdown be exercised in minutes
   * rather than days. 0 (or absent) means the day-based timeframe is used.
   */
  escrowMinutes?: number;
  /** ISO timestamp when the countdown hits zero. */
  escrowEndsAt?: string;
  /** Net amount held in the broker's held (escrow) balance for this booking. */
  escrowAmount?: number;
  /** Customer approved the booking — funds moved to the withdrawable wallet. */
  fundsReleased?: boolean;
  fundsReleasedAt?: string;
  /** Countdown expired — funds reversed back to the customer's phone number. */
  fundsReversed?: boolean;
  fundsReversedAt?: string;
  reversalReason?: string;
  /**
   * An admin stopped the retries for this booking. The reversal keeps being
   * rejected by the payment provider, and retrying it on every sweep burns
   * gateway and provider resources for no benefit. The booking is left for
   * manual handling instead of being retried.
   */
  reversalAbandoned?: boolean;
  reversalAbandonedAt?: string;
  reversalAbandonedReason?: string;
}

export interface BookingState {
  isBooked: boolean;
  bookingCount: number;
  latestBookingDate?: string;
}

/**
 * The recommendation, explorer, search and nearby queries all start here, and
 * until now the table had no index at all — every call was a full sequential
 * scan plus a sort. These cover the fixed predicates (available + listed) and
 * the columns the filters group by. Expression indexes (`lower(...)`, the
 * coordinate extraction) are created in
 * `PropertyService.ensurePerformanceIndexes()` because TypeORM decorators cannot
 * express them.
 */
@Index(['isAvailable', 'showOnLandingPage', 'createdAt'])
@Index(['listingKind', 'price'])
@Index(['propertyType', 'isAvailable'])
@Index(['district', 'subCounty'])
@Index(['brokersUniqueCode', 'isAvailable'])
@Entity()
export class PropertyEntity {
  /**
   * Primary key. New properties get a random UUID; legacy rows keep their
   * original integer-as-text id (the column was an integer SERIAL before the
   * UUID switch). The column type is pinned to `text` so TypeORM's schema
   * sync sees an exact match with the live column and does not try to
   * recreate it.
   */
  @PrimaryColumn({ type: 'text' })
  id!: string;

  @Column({default:''})
  title!: string;

  @Column({default:''})
  description!: string;

  @Column({default:''})
  propertyType!: string;

  @Column({default:'rent'})
  listingKind!: string;

  @Column({type:'int',nullable:true})
  bedrooms!: number | null;

  @Column({type:'int',nullable:true})
  bathrooms!: number | null;

  @Column({type:'text',nullable:true})
  measurement!: string | null;

  @Column({type:'float',nullable:true})
  areaSqm!: number | null;

  @Column({type:'json',nullable:true})
  imageUrl!: string[];

  @Column({type:'json',nullable:true})
  videoUrl!: string[];

  @Column({type:'json',nullable:true})
  postgis_spatial_field!: GeoSpatialField | null;

  @Column({default:false})
  isAvailable!: boolean;

  /**
   * When false the listing stays visible in the broker's console but is
   * excluded from the public landing page, explorer, search, nearby,
   * featured and filter-dropdown queries.
   */
  @Column({ default: true })
  showOnLandingPage!: boolean;

  @Column({default:new Date()})
  createdAt!: Date;

  @Column({nullable:true})
  updatedAt!: Date;

  @Column({default:''})
  location!: string;

  @Column({type:'text',nullable:true})
  subCounty!: string | null;

  @Column({type:'text',nullable:true})
  district!: string | null;

  @Column({default:''})
  brokersUniqueCode!: string;

  @Column({type:'json',nullable:true})
  allowedViewers!: AllowedViewer[];

  @Column({default:0})
  photoCount!: number;

  @Column({default:0})
  videoCount!: number;

  @Column({nullable:true})
  bookingStatus!: string;

  @Column({default:0})
  price!: number;

  @Column({default:0})
  brokerBookingFee!: number;

  @Column({default:''})
  brokerBrandName!: string;
}
