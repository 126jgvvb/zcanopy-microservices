import { Injectable, Logger, BadRequestException, ForbiddenException, OnModuleInit, OnModuleDestroy, Optional } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { HttpService } from '@nestjs/axios';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, FindOptionsSelect, ILike, Between, LessThan } from 'typeorm';
import Redis from 'ioredis';
import { Inject } from '@nestjs/common';
import { ClientGrpc } from '@nestjs/microservices';
import { lastValueFrom, firstValueFrom, timeout } from 'rxjs';
import { PropertyEntity, AllowedViewer, GeoSpatialField } from './entity/property.entity';
import { CustomerSearchEntity } from './entity/customer-search.entity';
import { CustomerPropertyAccessEntity } from './entity/customer-property-access.entity';
import { CustomerFavoriteEntity } from './entity/customer-favorite.entity';
import { CustomerCommentEntity } from './entity/customer-comment.entity';
import { CustomerRatingEntity } from './entity/customer-rating.entity';
import { ActivityService } from './activity/activity.service';
import { SessionService } from './activity/session.service';
import { MatchingService } from './matching/matching.service';
import { toListing } from './matching/listing-adapter';
import type { Preference } from './matching/domain/types';

/**
 * Default escrow window (in days) for a booking. The customer can change it
 * from their dashboard; this is what a booking gets when no timeframe is set.
 */
const DEFAULT_ESCROW_DAYS = 3; // 72 hours

export interface BrokerBookingRow {
  id: string;
  propertyId: string;
  propertyTitle: string;
  customerName: string;
  customerPhone: string;
  customerEmail: string;
  date: Date | string;
  status: string;
  amount: number;
  transactionCode: string;
  // Escrow state, so the broker console can show what the held balance is
  // made of and why it does (or does not) move.
  bookingCode: string;
  escrowEnabled: boolean;
  escrowAmount: number;
  fundsReleased: boolean;
  fundsReversed: boolean;
  escrowEndsAt: string;
}

export interface CreatePropertyDto {
  brokersUniqueCode: string;
  title?: string;
  description?: string;
  propertyType?: string;
  listingKind?: string;
  bedrooms?: number | null;
  bathrooms?: number | null;
  measurement?: string | null;
  areaSqm?: number | null;
  imageUrl?: string[];
  videoUrl: string[];
  location: string;
  subCounty?: string;
  district?: string;
  allowedViewers?: any[];
  maxProperties?: number;
  maxPhotosPerProperty?: number;
  maxVideosPerProperty?: number;
  maxVideoSizeMB?: number;
  lat?: number;
  lng?: number;
  coordinates?: { lat: number; lng: number };
  price?: number;
  brokerBookingFee?: number;
}

export interface AddAllowedViewerDto {
  brokerCode: string;
  customerPhone: string;
  customerName: string;
  transactionCode: string;
  amount: number;
  transactionId: string;
  date: string;
}

export interface RecordSearchDto {
  sessionToken: string;
  query: string;
  location: string;
  radius: number;
  propertyType?: string;
}

export interface BookingState {
  isBooked: boolean;
  bookingCount: number;
  latestBookingDate?: string;
}

/**
 * Shape returned by the customer booking read endpoints. Includes the booking
 * fund escrow fields used by the customer dashboard countdown widget.
 */
export interface CustomerBookingView {
  id: string;
  propertyId: string;
  propertyTitle: string;
  customerName: string;
  customerPhone: string;
  customerEmail?: string;
  date: string;
  amount: number;
  transactionCode: string;
  reason?: string;
  status?: string;
  location: string;
  imageUrl?: string;
  price?: number;
  listingKind?: string;
  bookingCode?: string;
  escrowEnabled?: boolean;
  escrowDays?: number;
  escrowMinutes?: number;
  escrowEndsAt?: string;
  escrowAmount?: number;
  fundsReleased?: boolean;
  fundsReversed?: boolean;
}

export interface FindNearbyDto {
  lat: number;
  lng: number;
  radiusKm: number;
  propertyType?: string;
  listingKind?: string;
  hasVideoTour?: boolean;
  page?: number;
  limit?: number;
  customerId?: string | null;
  deviceId?: string | null;
}

@Injectable()
export class PropertyService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PropertyService.name);
  private redis!: Redis;
  private redisSubscriber!: Redis;
  /**
   * Nearby watchers live in Redis, not process memory: an in-memory Map meant a
   * restart wiped every subscription and each replica only ever knew its own, so
   * matching depended on which pod happened to handle the publish.
   */
  private readonly nearbyRegistryKey = 'nearby:subscribers';
  private readonly nearbyEntryTtlMs = 24 * 60 * 60 * 1000;
  private escrowSweepInterval: ReturnType<typeof setInterval> | null = null;

  constructor(
    @InjectRepository(PropertyEntity)
    private readonly propertyRepo: Repository<PropertyEntity>,
    @InjectRepository(CustomerSearchEntity)
    private readonly searchRepo: Repository<CustomerSearchEntity>,
    @InjectRepository(CustomerPropertyAccessEntity)
    private readonly accessRepo: Repository<CustomerPropertyAccessEntity>,
    @InjectRepository(CustomerFavoriteEntity)
    private readonly favoriteRepo: Repository<CustomerFavoriteEntity>,
    @InjectRepository(CustomerCommentEntity)
    private readonly commentRepo: Repository<CustomerCommentEntity>,
    @InjectRepository(CustomerRatingEntity)
    private readonly ratingRepo: Repository<CustomerRatingEntity>,
    @Inject('AUTH_CLIENT') private readonly authClient: ClientGrpc,
    @Inject('CUSTOMER_CLIENT') private readonly customerClient: ClientGrpc,
    @Inject('BROKER_CLIENT') private readonly brokerClient: ClientGrpc,
    @Inject('PAYMENT_CLIENT') private readonly paymentClient: ClientGrpc,
    private readonly httpService: HttpService,
    @Optional() private readonly matching?: MatchingService,
    @Optional() private readonly activityService?: ActivityService,
    @Optional() private readonly sessions?: SessionService,
  ) {}

  async onModuleInit() {
    this.redis = new Redis({
      host: process.env.REDIS_HOST || 'localhost',
      port: Number(process.env.REDIS_PORT) || 6379,
      password: process.env.REDIS_PASSWORD || undefined,
      db: Number(process.env.REDIS_DB) || 0,
      connectTimeout: 10000,
      retryStrategy: (times) => Math.min(times * 500, 5000),
      maxRetriesPerRequest: 10,
      reconnectOnFailedAttempt: true,
      keepAlive: 60,
    });

    this.redisSubscriber = new Redis({
      host: process.env.REDIS_HOST || 'localhost',
      port: Number(process.env.REDIS_PORT) || 6379,
      password: process.env.REDIS_PASSWORD || undefined,
      db: Number(process.env.REDIS_DB) || 0,
      connectTimeout: 10000,
      retryStrategy: (times) => Math.min(times * 500, 5000),
      maxRetriesPerRequest: 10,
      reconnectOnFailedAttempt: true,
      keepAlive: 60,
    });

    this.redisSubscriber.subscribe('new_property_nearby', (err) => {
      if (err) {
        this.logger.error('Failed to subscribe to new_property_nearby', err);
      }
    });

    this.redisSubscriber.on('message', (channel, message) => {
      if (channel === 'new_property_nearby') {
        const raw = JSON.parse(message);
        const data = raw.data || raw;
        this.handleNearbyPropertyUpdate(data);
      }
    });

    // Periodically reverse booking escrows whose countdown expired so
    // customers get their money back even if they never open the dashboard.
    this.escrowSweepInterval = setInterval(() => {
      this.sweepExpiredEscrows().catch((err: Error) => {
        this.logger.error(`Periodic escrow sweep failed: ${err.message}`);
      });
    }, 15 * 60 * 1000);

    await this.ensurePerformanceIndexes();
    await this.assertSchema('property', [
      'user_sessions',
      'funnel_events',
      'demand_gaps',
      'match_alerts',
      'opportunity_alerts',
    ]);
  }

  /**
   * Reports required tables that do not exist yet.
   *
   * These services run with `synchronize: DB_SYNCHRONIZE !== 'false'`, so a
   * deployment that sets DB_SYNCHRONIZE=false never creates the new tables — and
   * a missing queue table makes notification features fail opaquely or silently.
   * One loud startup line names the tables and the fix instead.
   */
  private async assertSchema(label: string, tables: string[]): Promise<void> {
    if (process.env.DB_SCHEMA_CHECK === 'off') return;
    try {
      const rows = await this.propertyRepo.manager.connection.query(
        `SELECT table_name FROM information_schema.tables
          WHERE table_schema = current_schema() AND table_name = ANY($1)`,
        [tables],
      );
      const present = new Set(rows.map((row: { table_name: string }) => String(row.table_name)));
      const missing = tables.filter((table) => !present.has(table));
      if (missing.length) {
        this.logger.error(
          `${label}: missing table(s) ${missing.join(', ')} — redeploy with DB_SYNCHRONIZE unset or run scripts/sql/opportunity-alerts.sql. Notification features cannot deliver until these exist.`,
        );
      } else {
        this.logger.log(`${label}: schema OK (${tables.length} tables present)`);
      }
    } catch (err) {
      this.logger.warn(`Schema readiness check skipped: ${(err as Error).message}`);
    }
  }


  /**
   * Expression indexes TypeORM decorators cannot express. Every statement is
   * static DDL with no interpolated input, and `IF NOT EXISTS` makes it
   * idempotent so several replicas racing at boot is harmless. Set
   * `DB_ENSURE_INDEXES=false` to skip (e.g. when the role lacks DDL rights).
   */
  private async ensurePerformanceIndexes(): Promise<void> {
    if (process.env.DB_ENSURE_INDEXES === 'false') return;
    const table = this.propertyRepo.metadata.tableName;
    const statements = [
      `CREATE INDEX IF NOT EXISTS idx_prop_av_landing_created ON "${table}" ("isAvailable", "showOnLandingPage", "createdAt" DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_prop_type_lower ON "${table}" (lower("propertyType"))`,
      `CREATE INDEX IF NOT EXISTS idx_prop_subcounty_lower ON "${table}" (lower("subCounty"))`,
      `CREATE INDEX IF NOT EXISTS idx_prop_district_lower ON "${table}" (lower("district"))`,
      `CREATE INDEX IF NOT EXISTS idx_prop_location_lower ON "${table}" (lower("location"))`,
      `CREATE INDEX IF NOT EXISTS idx_prop_listing_kind_lower ON "${table}" (lower("listingKind"))`,
      `CREATE INDEX IF NOT EXISTS idx_prop_coord_lat ON "${table}" (((postgis_spatial_field->>'lat')::numeric))`,
      `CREATE INDEX IF NOT EXISTS idx_prop_coord_lng ON "${table}" (((postgis_spatial_field->>'lng')::numeric))`,
    ];
    for (const sql of statements) {
      try {
        await this.propertyRepo.query(sql);
      } catch (err) {
        this.logger.warn(`Index bootstrap skipped (${sql.slice(0, 60)}…): ${(err as Error).message}`);
      }
    }
  }

  async onModuleDestroy() {
    if (this.escrowSweepInterval) {
      clearInterval(this.escrowSweepInterval);
      this.escrowSweepInterval = null;
    }
    if (this.redis) {
      await this.redis.quit();
    }
    if (this.redisSubscriber) {
      await this.redisSubscriber.quit();
    }
  }

  private async handleNearbyPropertyUpdate(data: { propertyId: string; lat: number; lng: number; title: string; propertyType: string }) {
    try {
      const channelName = 'nearby_property_updates';
      const entries = await this.redis.hgetall(this.nearbyRegistryKey);
      const staleFields: string[] = [];
      const matchedCustomerIds: string[] = [];

      for (const [field, raw] of Object.entries(entries)) {
        let sub: { customerId: string; radius: number; lat: number; lng: number; propertyType?: string; updatedAt?: number };
        try {
          sub = JSON.parse(raw);
        } catch {
          staleFields.push(field);
          continue;
        }
        if (!sub?.customerId || Date.now() - Number(sub.updatedAt ?? 0) > this.nearbyEntryTtlMs) {
          staleFields.push(field);
          continue;
        }
        if (data.propertyType && sub.propertyType && data.propertyType !== sub.propertyType) {
          continue;
        }
        if (this.haversineDistance(sub.lat, sub.lng, data.lat, data.lng) <= sub.radius) {
          matchedCustomerIds.push(sub.customerId);
        }
      }

      if (staleFields.length) {
        await this.redis.hdel(this.nearbyRegistryKey, ...staleFields);
      }

      if (matchedCustomerIds.length > 0) {
        await this.redis.publish(channelName, JSON.stringify({
          propertyId: data.propertyId,
          title: data.title,
          lat: data.lat,
          lng: data.lng,
          matchedCustomers: [...new Set(matchedCustomerIds)],
        }));
      }
    } catch (err) {
      this.logger.error(`Failed to handle nearby property update for ${data.propertyId}:`, err);
    }
  }

  private haversineDistance(lat1: number, lng1: number, lat2: number, lng2: number): number {
    const R = 6371;
    const dLat = (lat2 - lat1) * Math.PI / 180;
    const dLng = (lng2 - lng1) * Math.PI / 180;
    const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
      Math.sin(dLng / 2) * Math.sin(dLng / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return R * c;
  }

  private generateBookingCode(): string {
    const min = 100000;
    const max = 999999;
    return String(Math.floor(Math.random() * (max - min + 1)) + min);
  }

  private normalizeListingKind(value?: string): 'sale' | 'rent' {
    const normalized = String(value ?? '').trim().toLowerCase();
    if (['sale', 'sell', 'buy', 'forsale', 'for-sale', 'for_sale'].includes(normalized)) {
      return 'sale';
    }
    if (['rent', 'rental', 'forrent', 'for-rent', 'for_rent'].includes(normalized)) {
      return 'rent';
    }
    return 'rent';
  }

  private hasVideoTour(p: PropertyEntity): boolean {
    return Array.isArray(p.videoUrl) && p.videoUrl.filter(Boolean).length > 0;
  }

  async createProperty(dto: CreatePropertyDto): Promise<PropertyEntity> {
    try {
      const rawLat = dto.coordinates?.lat ?? dto.lat;
      const rawLng = dto.coordinates?.lng ?? dto.lng;
      // Media is now attached after the listing row exists (the app publishes the
      // record first, then streams photos/video in the background), so a create
      // with empty image/video arrays must be accepted. Location and coordinates
      // stay required because the geo index and nearby queries depend on them.
      if (
        !dto.location ||
        rawLat == null ||
        rawLng == null
      ) {
        throw new BadRequestException(
          'location, lat and lng are required to create a property',
        );
      }

      const lat = Number(rawLat);
      const lng = Number(rawLng);
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
        throw new BadRequestException('Valid lat and lng are required to create a property');
      }
      dto.lat = lat;
      dto.lng = lng;
      dto.coordinates = { lat, lng };

      const price = Number(dto.price);
      if (!Number.isFinite(price) || price <= 0) {
        this.logger.log('Recieved 0 for price..aborting');
        throw new BadRequestException(
          'Invalid price identified',
        );
      }

      const brokerBookingFee =
        dto.brokerBookingFee == null ? 0 : Number(dto.brokerBookingFee);
      if (!Number.isFinite(brokerBookingFee) || brokerBookingFee < 0) {
        throw new BadRequestException('Invalid broker booking fee identified');
      }

      if (dto.maxProperties != null && dto.maxProperties > 0) {
        const existingCount = await this.propertyRepo.count({
          where: { brokersUniqueCode: dto.brokersUniqueCode },
        });
        if (existingCount >= dto.maxProperties) {
          throw new BadRequestException(
            `Broker has reached the maximum number of properties (${dto.maxProperties}) for the current subscription tier`,
          );
        }
      }

      const broker = await firstValueFrom(
        this.brokerClient.getService('BrokerService').GetBrokerByCode({ brokerCode: dto.brokersUniqueCode }).pipe(
          timeout(5000),
        ),
      );
      const brokerData = (broker as any)?.broker || broker || {};
      const subscriptionTier = brokerData.subscriptionTier || 'prop';
      const subscriptionExpiresAt = brokerData.subscriptionExpiresAt ? new Date(brokerData.subscriptionExpiresAt) : null;
      if (subscriptionTier !== 'prop' && subscriptionExpiresAt && subscriptionExpiresAt < new Date()) {
        throw new BadRequestException(`Your ${subscriptionTier} subscription has expired. Please renew to continue.`);
      }

      // A 0,0 point is how a caller says "I have no coordinates for this
      // property" (the broker confirmed they are not on site and only the
      // location name should be used), so store NULL rather than placing the
      // property in the ocean off West Africa.
      const hasCoordinates =
        dto.coordinates != null && dto.coordinates.lat !== 0 && dto.coordinates.lng !== 0;
      const geoField: GeoSpatialField | null = hasCoordinates
        ? { lat: dto.coordinates!.lat, lng: dto.coordinates!.lng }
        : null;

      const property = this.propertyRepo.create({
        id: randomUUID(),
        brokersUniqueCode: dto.brokersUniqueCode,
        title: dto.title ?? 'Default Property',
        description: dto.description ?? 'Auto-created property for verified broker',
        propertyType: dto.propertyType ?? 'RESIDENTIAL',
        listingKind: this.normalizeListingKind(dto.listingKind),
        bedrooms: dto.bedrooms ?? null,
        bathrooms: dto.bathrooms ?? null,
        measurement: dto.measurement ?? null,
        areaSqm: dto.areaSqm ?? null,
        imageUrl: dto.imageUrl ?? [],
        videoUrl: dto.videoUrl ?? [],
        location: dto.location ?? 'Unknown',
        subCounty: dto.subCounty ?? null,
        district: dto.district ?? null,
        allowedViewers: dto.allowedViewers ?? [],
        photoCount: dto.imageUrl?.length ?? 0,
        videoCount: dto.videoUrl?.length ?? 0,
        isAvailable: true,
        createdAt: new Date(),
        postgis_spatial_field: geoField,
        price,
        brokerBookingFee,
        brokerBrandName: '',
      });

      const saved = await this.propertyRepo.save(property);
      this.logger.log(`Created property ${saved.id} for broker code ${dto.brokersUniqueCode}`);

      try {
        const broker = await firstValueFrom(
          this.brokerClient.getService('BrokerService').GetBrokerByCode({ brokerCode: dto.brokersUniqueCode }).pipe(
            timeout(5000),
          ),
        );
        const brokerData = (broker as any)?.broker || broker || {};
        if (brokerData.brokerBrandName) {
          await this.propertyRepo.update(saved.id, { brokerBrandName: brokerData.brokerBrandName });
        }
      } catch (err) {
        this.logger.warn(`Failed to fetch broker brand name for property ${saved.id}: ${(err as Error).message}`);
      }

      if (geoField) {
        await this.redis.publish('new_property_nearby', JSON.stringify({
          propertyId: saved.id,
          lat: geoField.lat,
          lng: geoField.lng,
          title: saved.title,
          propertyType: saved.propertyType,
        }));
      }

      this.redis.publish('broker_property_created', JSON.stringify({
        brokerCode: saved.brokersUniqueCode,
        propertyId: saved.id,
        title: saved.title,
        location: saved.location,
        price: saved.price,
        brokerBookingFee: saved.brokerBookingFee,
        imageUrl: saved.imageUrl?.[0] || null,
        lat: saved.postgis_spatial_field?.lat || null,
        lng: saved.postgis_spatial_field?.lng || null,
        createdAt: saved.createdAt?.toISOString?.() || new Date().toISOString(),
        timestamp: new Date().toISOString(),
      }));

      return saved;
    } catch (err) {
      this.logger.error(`Failed to create property for broker ${dto.brokersUniqueCode}:`, err);
      throw err;
    }
  }

  async addAllowedViewer(dto: AddAllowedViewerDto): Promise<PropertyEntity> {
    try {
      const property = await this.propertyRepo.findOne({
        where: { brokersUniqueCode: dto.brokerCode },
      });

      if (!property) {
        throw new BadRequestException(`Property with broker code ${dto.brokerCode} not found`);
      }

      const viewer = {
        customerPhone: dto.customerPhone,
        customerName: dto.customerName,
        transactionCode: dto.transactionCode,
        amount: dto.amount,
        transactionId: dto.transactionId,
        date: dto.date,
      };

      property.allowedViewers = [...(property.allowedViewers ?? []), viewer];
      const saved = await this.propertyRepo.save(property);
      this.logger.log(`Added allowed viewer to property ${saved.id} for broker code ${dto.brokerCode}`);

      this.redis.publish('broker_booking_created', JSON.stringify({
        brokerCode: dto.brokerCode,
        propertyId: saved.id,
        propertyTitle: saved.title,
        customerName: dto.customerName,
        customerPhone: dto.customerPhone,
        amount: dto.amount,
        transactionCode: dto.transactionCode,
        timestamp: new Date().toISOString(),
      }));

      return saved;
    } catch (err) {
      this.logger.error(`Failed to add allowed viewer for broker ${dto.brokerCode}:`, err);
      throw err;
    }
  }

  async declineBooking(dto: { transactionCode: string }): Promise<{ success: boolean; message: string }> {
    try {
      const properties = await this.propertyRepo.find({
        where: {},
      });

      for (const property of properties) {
        const viewers = property.allowedViewers ?? [];
        const target = viewers.find((v: any) => v.transactionCode === dto.transactionCode);
        if (!target) continue;

        // Keep the declined booking for history but clear the active claim, and
        // re-list the property if no other active booking remains.
        property.allowedViewers = viewers.map((v: any) =>
          v.transactionCode === dto.transactionCode ? { ...v, status: 'declined', declinedAt: new Date().toISOString() } : v,
        );
        const stillActive = property.allowedViewers.some((v: any) => v && v.status === 'booked');
        if (!stillActive) {
          property.isAvailable = true;
        }
        await this.propertyRepo.save(property);
        this.logger.log(
          `Declined booking with transactionCode=${dto.transactionCode} from property ${property.id}; isAvailable=${property.isAvailable}`,
        );
        return { success: true, message: 'Booking declined successfully' };
      }

      return { success: false, message: 'Booking not found' };
    } catch (err) {
      this.logger.error(`Failed to decline booking ${dto.transactionCode}:`, err);
      throw err;
    }
  }

  /* ------------------------------------------------------------------ */
  /* Booking fund escrow                                                 */
  /* ------------------------------------------------------------------ */

  private async findBookingByCode(bookingCode: string): Promise<{ property: PropertyEntity; viewer: AllowedViewer; viewerIndex: number } | null> {
    const properties = await this.propertyRepo.find({ where: {} });
    for (const property of properties) {
      const viewers = property.allowedViewers || [];
      const viewerIndex = viewers.findIndex((v: any) => v && v.bookingCode === bookingCode);
      if (viewerIndex >= 0) {
        return { property, viewer: viewers[viewerIndex], viewerIndex };
      }
    }
    return null;
  }

  /**
   * True when a booking still has customer money sitting in escrow: the
   * countdown is running and neither the customer nor the sweep has moved the
   * money yet.
   */
  private viewerHoldsEscrow(viewer: any): boolean {
    if (!viewer) return false;
    if (viewer.fundsReleased || viewer.fundsReversed) return false;
    if (!viewer.escrowEnabled) return false;
    return Number(viewer.escrowAmount) > 0;
  }

  /**
   * True when a property has at least one active booking or customer funds
   * still held in escrow. Booked properties must not be deleted so booking
   * history and escrowed funds remain intact.
   */
  private hasActiveBooking(property: { allowedViewers?: any[] } | null | undefined): boolean {
    const viewers = property?.allowedViewers ?? [];
    return viewers.some((viewer: any) => viewer && (viewer.status === 'booked' || this.viewerHoldsEscrow(viewer)));
  }

  private ownsBooking(
    viewer: AllowedViewer,
    dto: { customerId?: string; customerPhone?: string; customerEmail?: string },
  ): boolean {
    if (dto.customerId && viewer.customerId && viewer.customerId === dto.customerId) return true;
    if (dto.customerPhone && viewer.customerPhone && viewer.customerPhone === dto.customerPhone) return true;
    if (dto.customerEmail && viewer.customerEmail && viewer.customerEmail.toLowerCase() === dto.customerEmail.toLowerCase()) return true;
    return false;
  }

  /**
   * Lets the customer configure the escrow countdown for one of their
   * bookings: the timeframe in days or minutes and whether the countdown runs
   * at all. Passing `reset: true` re-enables the countdown at the platform
   * default (72 hours). Disabling the countdown keeps the funds held until the
   * customer manually releases them (no automatic reversal).
   */
  async setBookingEscrow(
    dto: { bookingCode: string; customerId?: string; customerPhone?: string; customerEmail?: string; escrowDays?: number; escrowMinutes?: number; escrowEnabled?: boolean; reset?: boolean },
  ): Promise<{ success: boolean; message: string; bookingCode?: string; escrowEnabled?: boolean; escrowDays?: number; escrowMinutes?: number; escrowEndsAt?: string }> {
    try {
      if (!dto.bookingCode) {
        throw new BadRequestException('Booking code is required');
      }

      const found = await this.findBookingByCode(dto.bookingCode);
      if (!found) {
        throw new BadRequestException('Booking not found');
      }
      const { property, viewer, viewerIndex } = found;

      if (!this.ownsBooking(viewer, dto)) {
        throw new ForbiddenException('You are not allowed to change escrow settings for this booking');
      }

      if (viewer.fundsReleased || viewer.fundsReversed) {
        throw new BadRequestException('Escrow settings can no longer be changed for this booking');
      }
      if (viewer.status !== 'booked' && !this.viewerHoldsEscrow(viewer)) {
        throw new BadRequestException('This booking is no longer active');
      }

      const reset = dto.reset === true;
      if (!reset && dto.escrowEnabled === false) {
        // Stopping the countdown is the same as releasing the held funds to the
        // broker so they can be withdrawn. That action is final: it marks the
        // funds released, and later escrow changes/resets are rejected.
        const release = await this.releaseBookingFunds({
          bookingCode: dto.bookingCode,
          customerId: dto.customerId,
          customerPhone: dto.customerPhone,
          customerEmail: dto.customerEmail,
        });
        const after = await this.findBookingByCode(dto.bookingCode);
        const releasedViewer = after?.viewer;
        return {
          success: true,
          message: `Countdown stopped. ${release.message}`,
          bookingCode: dto.bookingCode,
          escrowEnabled: false,
          escrowDays: releasedViewer?.escrowDays ?? DEFAULT_ESCROW_DAYS,
          escrowMinutes: releasedViewer?.escrowMinutes ?? 0,
          escrowEndsAt: releasedViewer?.escrowEndsAt || '',
        };
      }
      const escrowEnabled = true;
      const escrowDays = reset
        ? DEFAULT_ESCROW_DAYS
        : Math.max(1, Math.min(365, Math.floor(Number(dto.escrowDays) || DEFAULT_ESCROW_DAYS)));

      // Minute granularity lets the customer pick hours/minutes and lets the
      // expiry (and therefore the automatic reversal) be exercised quickly.
      // Only use it when a positive amount was actually requested, otherwise
      // the day-based timeframe applies.
      const requestedMinutes = reset ? 0 : Math.floor(Number(dto.escrowMinutes) || 0);
      const escrowMinutes = escrowEnabled && requestedMinutes > 0
        ? Math.max(1, Math.min(365 * 24 * 60, requestedMinutes))
        : 0;

      const escrowEndsAt = escrowEnabled
        ? escrowMinutes > 0
          ? new Date(Date.now() + escrowMinutes * 60 * 1000).toISOString()
          : new Date(Date.now() + escrowDays * 24 * 60 * 60 * 1000).toISOString()
        : viewer.escrowEndsAt || '';

      const viewers = property.allowedViewers || [];
      viewers[viewerIndex] = { ...viewer, escrowEnabled, escrowDays, escrowMinutes, escrowEndsAt };
      property.allowedViewers = viewers;
      await this.propertyRepo.save(property);

      this.logger.log(
        `Set booking escrow for bookingCode=${dto.bookingCode}: reset=${reset} enabled=${escrowEnabled} days=${escrowDays} minutes=${escrowMinutes} endsAt=${escrowEndsAt}`,
      );

      return {
        success: true,
        message: reset
          ? `Escrow countdown reset to ${DEFAULT_ESCROW_DAYS * 24} hours (${DEFAULT_ESCROW_DAYS} days). The held funds return to you automatically if it expires.`
          : escrowEnabled
            ? escrowMinutes > 0
              ? `Escrow countdown set to ${escrowMinutes} minute(s). The held funds return to you automatically if it expires.`
              : `Escrow countdown set to ${escrowDays} day(s). The held funds return to you automatically if it expires.`
            : 'Escrow countdown disabled. The funds stay held until you release them.',
        bookingCode: dto.bookingCode,
        escrowEnabled,
        escrowDays,
        escrowMinutes,
        escrowEndsAt,
      };
    } catch (err) {
      this.logger.error(`Failed to set booking escrow for ${dto.bookingCode}:`, err);
      throw err;
    }
  }

  /**
   * Stops the escrow sweep from retrying a reversal that keeps failing.
   *
   * The payment provider rejects the disbursement (an invalid amount, a
   * closed mobile money account, ...), so every sweep burns a provider call
   * and writes another failed transaction row for a booking that will never
   * succeed. An admin can stop those retries and deal with the booking by
   * hand instead.
   */
  async stopBookingEscrowReversal(
    dto: { bookingCode: string; reason?: string; adminUsername?: string },
  ): Promise<{ success: boolean; message: string; bookingCode?: string }> {
    try {
      if (!dto.bookingCode) {
        throw new BadRequestException('Booking code is required');
      }

      const found = await this.findBookingByCode(dto.bookingCode);
      if (!found) {
        throw new BadRequestException('Booking not found');
      }
      const { property, viewer, viewerIndex } = found;

      if (viewer.fundsReversed) {
        throw new BadRequestException(
          'The funds for this booking were already reversed - there is nothing to retry',
        );
      }
      if (viewer.reversalAbandoned) {
        return {
          success: true,
          message: 'The retries for this reversal were already stopped',
          bookingCode: dto.bookingCode,
        };
      }

      const viewers = property.allowedViewers || [];
      const reason = (dto.reason || '').trim() || 'Stopped by an administrator';
      viewers[viewerIndex] = {
        ...viewer,
        reversalAbandoned: true,
        reversalAbandonedAt: new Date().toISOString(),
        reversalAbandonedReason: dto.adminUsername
          ? `${reason} (by ${dto.adminUsername})`
          : reason,
      };
      await this.propertyRepo.save(property);

      // Record the decision on the transaction row so the admin console can
      // show that the retries are stopped.
      try {
        await firstValueFrom(
          this.paymentClient
            .getService('PaymentService')
            .setReversalRetriesStopped({
              bookingCode: dto.bookingCode,
              stopped: true,
              adminUsername: dto.adminUsername || '',
              reason,
            })
            .pipe(timeout(10000)),
        );
      } catch (markErr) {
        this.logger.warn(
          `[escrow-sweep] could not mark the reversal transaction as stopped for booking=${dto.bookingCode}: ${(markErr as Error).message}`,
        );
      }

      this.logger.log(
        `[escrow-sweep] retries stopped for booking=${dto.bookingCode} by=${dto.adminUsername || 'admin'} reason=${reason}`,
      );

      return {
        success: true,
        message: 'The reversal retries for this booking have been stopped',
        bookingCode: dto.bookingCode,
      };
    } catch (err) {
      this.logger.error(
        `Failed to stop the escrow reversal retries for ${dto.bookingCode}:`,
        err,
      );
      throw err;
    }
  }

  /**
   * Starts the escrow sweep retrying a booking again after an admin stopped
   * the retries.
   */
  async resumeBookingEscrowReversal(
    dto: { bookingCode: string; adminUsername?: string },
  ): Promise<{ success: boolean; message: string; bookingCode?: string }> {
    try {
      if (!dto.bookingCode) {
        throw new BadRequestException('Booking code is required');
      }

      const found = await this.findBookingByCode(dto.bookingCode);
      if (!found) {
        throw new BadRequestException('Booking not found');
      }
      const { property, viewer, viewerIndex } = found;

      if (viewer.fundsReversed) {
        throw new BadRequestException(
          'The funds for this booking were already reversed - there is nothing to retry',
        );
      }
      if (!viewer.reversalAbandoned) {
        return {
          success: true,
          message: 'The retries for this reversal are already running',
          bookingCode: dto.bookingCode,
        };
      }

      const viewers = property.allowedViewers || [];
      viewers[viewerIndex] = {
        ...viewer,
        reversalAbandoned: false,
        reversalAbandonedAt: undefined,
        reversalAbandonedReason: undefined,
      };
      await this.propertyRepo.save(property);

      try {
        await firstValueFrom(
          this.paymentClient
            .getService('PaymentService')
            .setReversalRetriesStopped({
              bookingCode: dto.bookingCode,
              stopped: false,
              adminUsername: dto.adminUsername || '',
            })
            .pipe(timeout(10000)),
        );
      } catch (markErr) {
        this.logger.warn(
          `[escrow-sweep] could not mark the reversal transaction as retrying for booking=${dto.bookingCode}: ${(markErr as Error).message}`,
        );
      }

      this.logger.log(
        `[escrow-sweep] retries resumed for booking=${dto.bookingCode} by=${dto.adminUsername || 'admin'}`,
      );

      return {
        success: true,
        message: 'The reversal retries for this booking have resumed',
        bookingCode: dto.bookingCode,
      };
    } catch (err) {
      this.logger.error(
        `Failed to resume the escrow reversal retries for ${dto.bookingCode}:`,
        err,
      );
      throw err;
    }
  }

  /**
   * Customer approves the booking: the held (escrow) funds are moved from the
   * broker's held balance into their withdrawable wallet balance.
   */
  async releaseBookingFunds(
    dto: { bookingCode: string; customerId?: string; customerPhone?: string; customerEmail?: string },
  ): Promise<{ success: boolean; message: string }> {
    try {
      if (!dto.bookingCode) {
        throw new BadRequestException('Booking code is required');
      }

      const found = await this.findBookingByCode(dto.bookingCode);
      if (!found) {
        throw new BadRequestException('Booking not found');
      }
      const { property, viewer, viewerIndex } = found;

      if (!this.ownsBooking(viewer, dto)) {
        throw new ForbiddenException('You are not allowed to release funds for this booking');
      }

      if (viewer.fundsReleased) {
        return { success: true, message: 'Funds for this booking have already been released' };
      }
      if (viewer.fundsReversed) {
        throw new BadRequestException('Funds for this booking were already reversed back to you');
      }
      if (viewer.status !== 'booked') {
        throw new BadRequestException('This booking is no longer active');
      }

      const escrowAmount = Number(viewer.escrowAmount) || 0;
      if (escrowAmount <= 0) {
        throw new BadRequestException('No escrowed funds are recorded for this booking');
      }

      // Move the held funds into the broker's withdrawable wallet.
      let release: any = null;
      try {
        release = await firstValueFrom(
          this.brokerClient
            .getService('BrokerService')
            .releaseBookingEscrow({
              brokerCode: property.brokersUniqueCode,
              amount: escrowAmount,
              bookingReference: dto.bookingCode,
            })
            .pipe(timeout(10000)),
        );
      } catch (brokerErr) {
        this.logger.error(
          `Failed to release escrow for booking ${dto.bookingCode} via broker service: ${(brokerErr as Error).message}`,
        );
      }

      if (!release || release.success !== true) {
        throw new BadRequestException(release?.message || 'Could not move the held funds to the broker wallet. Please try again.');
      }

      const viewers = property.allowedViewers || [];
      viewers[viewerIndex] = {
        ...viewer,
        escrowEnabled: false,
        fundsReleased: true,
        fundsReleasedAt: new Date().toISOString(),
      };
      property.allowedViewers = viewers;
      await this.propertyRepo.save(property);

      // Let the broker side know their held funds became withdrawable.
      this.redis.publish(
        'broker_booking_funds_released',
        JSON.stringify({
          brokerCode: property.brokersUniqueCode,
          propertyId: property.id,
          propertyTitle: property.title,
          customerName: viewer.customerName,
          customerPhone: viewer.customerPhone,
          amount: escrowAmount,
          bookingCode: dto.bookingCode,
          transactionCode: viewer.transactionCode,
          timestamp: new Date().toISOString(),
        }),
      );

      if (viewer.customerId) {
        try {
          await lastValueFrom(
            this.customerClient
              .getService('CustomerService')
              .createNotification({
                customerId: viewer.customerId,
                title: 'Booking funds released',
                body: `You approved the booking for "${property.title}". UGX ${escrowAmount.toLocaleString()} was released to the broker.`,
                type: 'booking',
                dataJson: JSON.stringify({
                  propertyId: property.id,
                  bookingCode: dto.bookingCode,
                  transactionCode: viewer.transactionCode,
                }),
              })
              .pipe(timeout(5000)),
          );
        } catch (notifErr) {
          this.logger.warn(
            `Failed to create funds-released notification for booking ${dto.bookingCode}: ${(notifErr as Error).message}`,
          );
        }
      }

      this.logger.log(`Released booking escrow for bookingCode=${dto.bookingCode} amount=${escrowAmount}`);

      return {
        success: true,
        message: 'Funds released. The broker can now withdraw the booking payment.',
      };
    } catch (err) {
      this.logger.error(`Failed to release booking escrow for ${dto.bookingCode}:`, err);
      throw err;
    }
  }

  /**
   * Customer-initiated refusal: cancel the booking and reverse the held escrow
   * funds back to the customer immediately (instead of waiting for the countdown
   * to expire). Mirrors the per-viewer reversal in `sweepExpiredEscrows` for a
   * single booking, guarded so only the booking owner can do it.
   */
  async refuseBookingFunds(
    dto: { bookingCode: string; customerId?: string; customerPhone?: string; customerEmail?: string; reason?: string },
  ): Promise<{ success: boolean; message: string }> {
    try {
      if (!dto.bookingCode) {
        throw new BadRequestException('Booking code is required');
      }

      const found = await this.findBookingByCode(dto.bookingCode);
      if (!found) {
        throw new BadRequestException('Booking not found');
      }
      const { property, viewer, viewerIndex } = found;

      if (!this.ownsBooking(viewer, dto)) {
        throw new ForbiddenException('You are not allowed to cancel this booking');
      }
      if (viewer.fundsReleased) {
        throw new BadRequestException('Funds for this booking were already released to the broker');
      }
      if (viewer.fundsReversed) {
        return { success: true, message: 'Funds for this booking have already been refunded to you' };
      }

      const escrowAmount = Number(viewer.escrowAmount) || 0;
      const reason = dto.reason || 'Cancelled by customer before the escrow window ended';

      // Nothing held (legacy/free booking): just close it out and re-list.
      if (escrowAmount <= 0) {
        const viewers = property.allowedViewers || [];
        viewers[viewerIndex] = {
          ...viewer,
          escrowEnabled: false,
          status: 'reversed',
          fundsReversed: true,
          fundsReversedAt: new Date().toISOString(),
          reversalReason: reason,
        };
        const stillActive = viewers.some((v: any) => v && v.status === 'booked');
        if (!stillActive) property.isAvailable = true;
        property.allowedViewers = viewers;
        await this.propertyRepo.save(property);
        return { success: true, message: 'Booking cancelled.' };
      }

      // Step 1: pay the money back to the customer's mobile money number.
      let reversal: any = null;
      try {
        reversal = await firstValueFrom(
          this.paymentClient
            .getService('PaymentService')
            .reverseEscrowToCustomer({
              customerPhone: viewer.customerPhone,
              customerName: viewer.customerName,
              customerEmail: viewer.customerEmail,
              customerId: viewer.customerId,
              amount: escrowAmount,
              propertyId: property.id,
              brokerCode: property.brokersUniqueCode,
              bookingCode: dto.bookingCode,
              reason,
            })
            .pipe(timeout(120000)),
        );
      } catch (payErr) {
        this.logger.error(
          `Failed to reverse escrow for booking ${dto.bookingCode}: ${(payErr as Error).message}`,
        );
      }

      if (!reversal || reversal.success !== true) {
        throw new BadRequestException(
          reversal?.message || 'Could not refund the booking. Please try again.',
        );
      }

      // Step 2: take the funds off the broker's held balance (best effort).
      try {
        await lastValueFrom(
          this.brokerClient
            .getService('BrokerService')
            .reverseBookingEscrow({
              brokerCode: property.brokersUniqueCode,
              amount: escrowAmount,
              bookingReference: dto.bookingCode,
            })
            .pipe(timeout(10000)),
        );
      } catch (brokerErr) {
        this.logger.error(
          `Failed to adjust broker held balance for booking ${dto.bookingCode}: ${(brokerErr as Error).message}`,
        );
      }

      const viewers = property.allowedViewers || [];
      viewers[viewerIndex] = {
        ...viewer,
        escrowEnabled: false,
        status: 'reversed',
        fundsReversed: true,
        fundsReversedAt: new Date().toISOString(),
        reversalReason: reason,
      };
      const stillActive = viewers.some((v: any) => v && v.status === 'booked');
      if (!stillActive) property.isAvailable = true;
      property.allowedViewers = viewers;
      await this.propertyRepo.save(property);

      this.redis.publish(
        'broker_booking_funds_reversed',
        JSON.stringify({
          brokerCode: property.brokersUniqueCode,
          propertyId: property.id,
          propertyTitle: property.title,
          customerName: viewer.customerName,
          customerPhone: viewer.customerPhone,
          amount: escrowAmount,
          bookingCode: dto.bookingCode,
          timestamp: new Date().toISOString(),
        }),
      );

      if (viewer.customerId) {
        try {
          await lastValueFrom(
            this.customerClient
              .getService('CustomerService')
              .createNotification({
                customerId: viewer.customerId,
                title: 'Booking cancelled',
                body: `You cancelled your booking of "${property.title}". UGX ${escrowAmount.toLocaleString()} was refunded to ${viewer.customerPhone}.`,
                type: 'booking',
                dataJson: JSON.stringify({
                  propertyId: property.id,
                  bookingCode: dto.bookingCode,
                  transactionCode: viewer.transactionCode,
                }),
              })
              .pipe(timeout(5000)),
          );
        } catch (notifErr) {
          this.logger.warn(
            `Failed to create booking-cancelled notification for ${dto.bookingCode}: ${(notifErr as Error).message}`,
          );
        }
      }

      this.logger.log(`Refused booking escrow for bookingCode=${dto.bookingCode} amount=${escrowAmount}`);
      return {
        success: true,
        message: `Booking cancelled. UGX ${escrowAmount.toLocaleString()} is being refunded to ${viewer.customerPhone}.`,
      };
    } catch (err) {
      this.logger.error(`Failed to refuse booking escrow for ${dto.bookingCode}:`, err);
      throw err;
    }
  }

  /**
   * Reverses every booking whose escrow countdown has expired: the funds are
   * paid back to the customer's mobile money number, removed from the
   * broker's held balance, and the property is re-listed when no other
   * active booking remains. Failed disbursements are retried on the next
   * sweep. Never throws — safe to call from read paths and the periodic timer.
   */
  async sweepExpiredEscrows(): Promise<{ success: boolean; message: string; reversedCount: number }> {
    try {
      const now = Date.now();
      let reversedCount = 0;
      let touchedProperties = 0;
      let skippedCount = 0;

      const properties = await this.propertyRepo.find({ where: {} });
      for (const property of properties) {
        const viewers = property.allowedViewers || [];

        // Any escrow-era booking whose countdown expired gets its funds
        // reversed — including ones the broker revoked/declined before the
        // countdown ran out (only paid bookings carry escrow fields, so
        // legacy viewers without them are skipped naturally).
        const hasExpired = viewers.some(
          (v: any) =>
            v &&
            v.escrowEnabled &&
            v.escrowEndsAt &&
            Number.isFinite(new Date(v.escrowEndsAt).getTime()) &&
            new Date(v.escrowEndsAt).getTime() <= now &&
            !v.fundsReleased &&
            !v.fundsReversed,
        );
        if (!hasExpired) continue;

        let changed = false;

        for (let i = 0; i < viewers.length; i++) {
          const viewer = viewers[i];
          if (!viewer || !viewer.escrowEnabled || !viewer.escrowEndsAt) continue;
          if (viewer.fundsReleased || viewer.fundsReversed) continue;

          // An admin stopped the retries for this booking: the reversal keeps
          // being rejected, so it is left for manual handling instead of
          // burning a provider call on every sweep.
          if (viewer.reversalAbandoned) {
            skippedCount++;
            continue;
          }

          const endsAt = new Date(viewer.escrowEndsAt).getTime();
          if (!Number.isFinite(endsAt) || endsAt > now) continue;

          const escrowAmount = Number(viewer.escrowAmount) || 0;

          if (escrowAmount <= 0) {
            // Nothing was held for this booking — close it out so the sweep
            // stops re-processing it.
            viewers[i] = {
              ...viewer,
              status: 'reversed',
              fundsReversed: true,
              fundsReversedAt: new Date().toISOString(),
              reversalReason: 'Escrow countdown expired (no held funds recorded)',
            };
            changed = true;
            continue;
          }

          // Step 1: pay the money back to the customer's mobile money number.
          let reversal: any = null;
          try {
            reversal = await firstValueFrom(
              this.paymentClient
                .getService('PaymentService')
                .reverseEscrowToCustomer({
                  customerPhone: viewer.customerPhone,
                  customerName: viewer.customerName,
                  customerEmail: viewer.customerEmail,
                  customerId: viewer.customerId,
                  amount: escrowAmount,
                  propertyId: property.id,
                  brokerCode: property.brokersUniqueCode,
                  bookingCode: viewer.bookingCode || '',
                  reason: 'Escrow countdown expired without customer approval',
                })
                .pipe(timeout(120000)),
            );
          } catch (payErr) {
            this.logger.error(
              `[escrow-sweep] reversal call failed for booking=${viewer.bookingCode}: ${(payErr as Error).message}`,
            );
          }

          if (!reversal || reversal.success !== true) {
            // Disbursement failed — leave the booking untouched so the next
            // sweep retries it.
            this.logger.warn(
              `[escrow-sweep] reversal unsuccessful for booking=${viewer.bookingCode}; will retry on next sweep`,
            );
            continue;
          }

          // Step 2: take the funds off the broker's held balance (best
          // effort — the broker side clamps at zero).
          try {
            await lastValueFrom(
              this.brokerClient
                .getService('BrokerService')
                .reverseBookingEscrow({
                  brokerCode: property.brokersUniqueCode,
                  amount: escrowAmount,
                  bookingReference: viewer.bookingCode || '',
                })
                .pipe(timeout(10000)),
            );
          } catch (brokerErr) {
            this.logger.error(
              `[escrow-sweep] failed to adjust broker held balance for booking=${viewer.bookingCode}: ${(brokerErr as Error).message}`,
            );
          }

          viewers[i] = {
            ...viewer,
            status: 'reversed',
            fundsReversed: true,
            fundsReversedAt: new Date().toISOString(),
            reversalReason: reversal.message || 'Escrow countdown expired',
          };
          changed = true;
          reversedCount++;

          // Notify the customer that their funds were returned.
          if (viewer.customerId) {
            try {
              await lastValueFrom(
                this.customerClient
                  .getService('CustomerService')
                  .createNotification({
                    customerId: viewer.customerId,
                    title: 'Booking funds returned',
                    body: `The escrow period for your booking of "${property.title}" expired. UGX ${escrowAmount.toLocaleString()} was sent back to ${viewer.customerPhone}.`,
                    type: 'booking',
                    dataJson: JSON.stringify({
                      propertyId: property.id,
                      bookingCode: viewer.bookingCode || '',
                      transactionCode: viewer.transactionCode,
                    }),
                  })
                  .pipe(timeout(5000)),
              );
            } catch (notifErr) {
              this.logger.warn(
                `[escrow-sweep] failed to notify customer for booking=${viewer.bookingCode}: ${(notifErr as Error).message}`,
              );
            }
          }
        }

        if (changed) {
          // Re-list the property when no active booking claim remains.
          const stillActive = viewers.some((v: any) => v && v.status === 'booked');
          if (!stillActive) {
            property.isAvailable = true;
          }
          property.allowedViewers = viewers;
          await this.propertyRepo.save(property);
          touchedProperties++;
        }
      }

      if (reversedCount > 0) {
        this.logger.log(
          `[escrow-sweep] reversed ${reversedCount} expired booking(s) across ${touchedProperties} propert(y/ies)`,
        );
      }
      if (skippedCount > 0) {
        this.logger.log(
          `[escrow-sweep] skipped ${skippedCount} booking(s) whose reversal retries were stopped by an admin`,
        );
      }

      return {
        success: true,
        message: `Escrow sweep complete: ${reversedCount} booking(s) reversed${skippedCount > 0 ? `, ${skippedCount} skipped (retries stopped)` : ''}`,
        reversedCount,
      };
    } catch (err) {
      this.logger.error(`[escrow-sweep] failed: ${(err as Error).message}`);
      return {
        success: false,
        message: `Escrow sweep failed: ${(err as Error).message}`,
        reversedCount: 0,
      };
    }
  }

  async getProperties(query: { page: number; limit: number; brokerCode?: string; location?: string; propertyType?: string; listingKind?: string; hasVideoTour?: boolean; subCounty?: string; district?: string; sortBy?: string; sortOrder?: string; minAmount?: number; maxAmount?: number; fromDate?: string; toDate?: string; id?: string }): Promise<{ properties: Array<{ id: string; title: string; description: string; propertyType: string; listingKind: string; bedrooms: number | null; bathrooms: number | null; measurement: string | null; areaSqm: number | null; hasVideoTour: boolean; location: string; brokersUniqueCode: string; isAvailable: boolean; createdAt: Date; updatedAt?: Date; photoCount: number; videoCount: number; postgisSpatialField: string | null; imageUrl: string[]; videoUrl: string[]; price: number; brokerBookingFee: number; bookingState: BookingState | null }>; total: number }> {
    try {
      const page = Number(query.page) || 1;
      const limit = Number(query.limit) || 10;
      const where: any = query.brokerCode
        ? { brokersUniqueCode: query.brokerCode }
        // Public listing: exclude broker-hidden listings.
        : { showOnLandingPage: true };

      const qb = this.propertyRepo.createQueryBuilder('property').where(where);

      if (query.id) {
        qb.andWhere('property.id = :id', { id: query.id });
      }

      if (query.location) {
        qb.andWhere('property.location ILIKE :location', { location: `%${query.location}%` });
      }

      if (query.subCounty) {
        qb.andWhere('property.subCounty ILIKE :subCounty', { subCounty: `%${query.subCounty}%` });
      }

      if (query.district) {
        qb.andWhere('property.district ILIKE :district', { district: `%${query.district}%` });
      }

      if (query.propertyType) {
        qb.andWhere('property.propertyType ILIKE :propertyType', { propertyType: query.propertyType });
      }

      if (query.listingKind) {
        const listingKind = this.normalizeListingKind(query.listingKind);
        qb.andWhere(
          `LOWER(property.listingKind) = :listingKind${listingKind === 'rent' ? ' OR property.listingKind IS NULL' : ''}`,
          { listingKind },
        );
      }

      if (query.hasVideoTour === true) {
        qb.andWhere(`property.videoUrl IS NOT NULL AND CASE WHEN jsonb_typeof((property.videoUrl)::jsonb) = 'array' THEN jsonb_array_length((property.videoUrl)::jsonb) ELSE 0 END > 0`);
      }

      if (query.fromDate) {
        const from = new Date(query.fromDate);
        from.setUTCHours(0, 0, 0, 0);
        qb.andWhere('property.createdAt >= :fromDate', { fromDate: from });
      }

      if (query.toDate) {
        const to = new Date(query.toDate);
        to.setUTCHours(23, 59, 59, 999);
        qb.andWhere('property.createdAt <= :toDate', { toDate: to });
      }

      if (query.minAmount != null || query.maxAmount != null) {
        qb.andWhere(
          `EXISTS (
            SELECT 1 FROM jsonb_array_elements(property.allowedViewers) AS viewer
            WHERE (viewer->>'amount')::numeric BETWEEN :minAmount AND :maxAmount
          )`,
          {
            minAmount: query.minAmount ?? 0,
            maxAmount: query.maxAmount ?? Number.MAX_SAFE_INTEGER,
          },
        );
      }

      const sortBy = query.sortBy || 'createdAt';
      const sortOrder = query.sortOrder === 'ASC' ? 'ASC' : 'DESC';
      qb.orderBy(`property.${sortBy}`, sortOrder);
      qb.skip((page - 1) * limit);
      qb.take(limit);

      const [properties, total] = await qb.getManyAndCount();

      return {
        properties: properties.map(p => ({
          id: p.id,
          title: p.title,
          description: p.description,
          propertyType: p.propertyType,
          listingKind: this.normalizeListingKind(p.listingKind),
          bedrooms: p.bedrooms ?? null,
          bathrooms: p.bathrooms ?? null,
          measurement: p.measurement ?? null,
          areaSqm: p.areaSqm ?? null,
          hasVideoTour: this.hasVideoTour(p),
          location: p.location,
          brokersUniqueCode: p.brokersUniqueCode,
          isAvailable: p.isAvailable,
          showOnLandingPage: p.showOnLandingPage ?? true,
          subCounty: p.subCounty ?? null,
          district: p.district ?? null,
          createdAt: p.createdAt,
          updatedAt: p.updatedAt,
          photoCount: p.photoCount,
          videoCount: p.videoCount,
          postgisSpatialField: p.postgis_spatial_field ? JSON.stringify(p.postgis_spatial_field) : null,
          imageUrl: p.imageUrl,
          videoUrl: p.videoUrl,
          price: p.price,
          brokerBookingFee: p.brokerBookingFee,
          bookingState: this.computeBookingState(p),
        })),
        total,
      };
    } catch (err) {
      this.logger.error('Failed to get properties:', err);
      throw err;
    }
  }

  async updateProperty(id: string, dto: Partial<CreatePropertyDto> & { isAvailable?: boolean; showOnLandingPage?: boolean }): Promise<PropertyEntity> {
    try {
      const property = await this.propertyRepo.findOne({ where: { id } });
      if (!property) {
        throw new BadRequestException(`Property with id ${id} not found`);
      }

      const updateData: any = { updatedAt: new Date() };
      if (dto.title != null) updateData.title = dto.title;
      if (dto.description != null) updateData.description = dto.description;
      if (dto.location != null) updateData.location = dto.location;
      if (dto.subCounty != null) updateData.subCounty = dto.subCounty;
      if (dto.district != null) updateData.district = dto.district;
      if (dto.propertyType != null) updateData.propertyType = dto.propertyType;
      if (dto.listingKind != null) updateData.listingKind = this.normalizeListingKind(dto.listingKind);
      if (dto.bedrooms != null) updateData.bedrooms = dto.bedrooms;
      if (dto.bathrooms != null) updateData.bathrooms = dto.bathrooms;
      if (dto.measurement != null) updateData.measurement = dto.measurement;
      if (dto.areaSqm != null) updateData.areaSqm = dto.areaSqm;
      if (dto.imageUrl != null) {
        updateData.imageUrl = dto.imageUrl;
        updateData.photoCount = dto.imageUrl.length;
      }
      if (dto.videoUrl != null) {
        updateData.videoUrl = dto.videoUrl;
        updateData.videoCount = dto.videoUrl.length;
      }
      const rawLat = dto.coordinates?.lat ?? dto.lat;
      const rawLng = dto.coordinates?.lng ?? dto.lng;
      if (rawLat != null || rawLng != null) {
        const lat = Number(rawLat);
        const lng = Number(rawLng);
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
          throw new BadRequestException('Valid lat and lng are required to update coordinates');
        }
        // Same convention as createProperty: 0,0 means "no coordinates".
        const hasCoordinates = lat !== 0 && lng !== 0;
        const geoField: GeoSpatialField | null = hasCoordinates
          ? { lat, lng }
          : null;
        updateData.postgis_spatial_field = geoField;
      }
      if (dto.price != null) {
        const price = Number(dto.price);
        if (!Number.isFinite(price) || price < 0) {
          throw new BadRequestException('Invalid price identified');
        }
        updateData.price = price;
      }
      if (dto.brokerBookingFee != null) {
        const brokerBookingFee = Number(dto.brokerBookingFee);
        if (!Number.isFinite(brokerBookingFee) || brokerBookingFee < 0) {
          throw new BadRequestException('Invalid broker booking fee identified');
        }
        updateData.brokerBookingFee = brokerBookingFee;
      }

      // Re-listing a booked property. Booking history is preserved: active
      // viewers are marked 'released' instead of deleted, so past bookings
      // remain visible on customer dashboards while the property becomes
      // bookable again.
      if (dto.showOnLandingPage != null) {
        // Nullish coalescing is right here: an explicit false must be kept.
        updateData.showOnLandingPage = dto.showOnLandingPage;
      }
      if (dto.isAvailable != null) {
        const wasAvailable = property.isAvailable;
        updateData.isAvailable = dto.isAvailable;

        if (dto.isAvailable && !wasAvailable) {
          const viewers = property.allowedViewers ?? [];
          const released = viewers.map((v: any) => {
            if (!v || v.status !== 'booked') return v;
            // A booking whose money is still escrowed stays open: the customer
            // has not released it, so it is still theirs. Closing it here
            // would strand the funds - the customer could no longer approve
            // them and the held balance would never come back down.
            if (this.viewerHoldsEscrow(v)) return v;
            return { ...v, status: 'released', releasedAt: new Date().toISOString() };
          });
          if (released.length !== viewers.length || viewers.some((v: any, i: number) => v !== released[i])) {
            updateData.allowedViewers = released;
          }
          this.logger.log(
            `Property ${id} made available: released ${viewers.filter((v: any) => v?.status === 'booked').length} active booking(s), history retained`,
          );
        }
      }

      await this.propertyRepo.update(id, updateData);
      const updated = await this.propertyRepo.findOne({ where: { id } });
      if (!updated) {
        throw new BadRequestException(`Property with id ${id} not found after update`);
      }
      this.logger.log(`Updated property ${id}`);

      this.redis.publish('broker_property_updated', JSON.stringify({
        brokerCode: property.brokersUniqueCode,
        propertyId: updated.id,
        title: updated.title,
        location: updated.location,
        price: updated.price,
        brokerBookingFee: updated.brokerBookingFee,
        isAvailable: updated.isAvailable,
        showOnLandingPage: updated.showOnLandingPage,
        imageUrl: updated.imageUrl?.[0] || null,
        lat: updated.postgis_spatial_field?.lat || null,
        lng: updated.postgis_spatial_field?.lng || null,
        updatedAt: updated.updatedAt?.toISOString?.() || new Date().toISOString(),
        timestamp: new Date().toISOString(),
      }));

      return updated;
    } catch (err) {
      this.logger.error(`Failed to update property ${id}:`, err);
      throw err;
    }
  }

  async deleteProperty(id: string): Promise<{ success: boolean; message: string }> {
    try {
      if (!id || typeof id !== 'string' || id.trim().length === 0) {
        throw new BadRequestException('Property id is required');
      }

      const trimmed = id.trim();

      if (trimmed.toUpperCase().startsWith('BROKER')) {
        return this.deletePropertiesByBrokerCode(trimmed);
      }

      const property = await this.propertyRepo.findOne({ where: { id: trimmed } });
      if (!property) {
        throw new BadRequestException(`Property with id ${trimmed} not found`);
      }

      if (this.hasActiveBooking(property)) {
        throw new BadRequestException(
          `Cannot delete property ${trimmed}: it has an active booking. Release or complete the booking before deleting.`,
        );
      }

      await this.propertyRepo.delete(trimmed);
      this.logger.log(`Deleted property ${trimmed}`);

      this.redis.publish('broker_property_deleted', JSON.stringify({
        brokerCode: property.brokersUniqueCode,
        propertyId: property.id,
        title: property.title,
        timestamp: new Date().toISOString(),
      }));

      return { success: true, message: `Property ${trimmed} deleted successfully` };
    } catch (err) {
      this.logger.error(`Failed to delete property ${id}:`, err);
      throw err;
    }
  }

  async deletePropertiesByBrokerCode(brokerCode: string): Promise<{ success: boolean; message: string; deletedCount: number }> {
    try {
      if (!brokerCode || typeof brokerCode !== 'string' || brokerCode.trim().length === 0) {
        throw new BadRequestException('brokerCode is required');
      }

      const properties = await this.propertyRepo.find({ where: { brokersUniqueCode: brokerCode } });
      if (properties.length === 0) {
        return { success: true, message: `No properties found for broker code ${brokerCode}`, deletedCount: 0 };
      }

      const booked = properties.filter((property) => this.hasActiveBooking(property));
      if (booked.length > 0) {
        throw new BadRequestException(
          `Cannot delete properties for broker ${brokerCode}: ${booked.length} propert${booked.length === 1 ? 'y has' : 'ies have'} an active booking. Release or complete the booking before deleting.`,
        );
      }

      const ids = properties.map(p => p.id);
      await this.propertyRepo.delete(ids);

      for (const property of properties) {
        this.redis.publish('broker_property_deleted', JSON.stringify({
          brokerCode: property.brokersUniqueCode,
          propertyId: property.id,
          title: property.title,
          timestamp: new Date().toISOString(),
        }));
      }

      this.logger.log(`Deleted ${properties.length} properties for broker code ${brokerCode}`);
      return { success: true, message: `Deleted ${properties.length} properties for broker code ${brokerCode}`, deletedCount: properties.length };
    } catch (err) {
      this.logger.error(`Failed to delete properties for broker ${brokerCode}:`, err);
      throw err;
    }
  }

  /**
   * Reverse-geocode coordinates using the Google Maps Geocoding API and
   * derive a human-readable location name plus the sub-county and district.
   */
  async resolveLocationName(dto: { lat: number; lng: number }): Promise<{
    locationName: string;
    subCounty: string | null;
    district: string | null;
    formattedAddress: string | null;
  }> {
    const apiKey = process.env.GOOGLE_MAPS_API_KEY;
    if (!apiKey) {
      this.logger.warn('GOOGLE_MAPS_API_KEY is not set; cannot resolve location');
      return { locationName: '', subCounty: null, district: null, formattedAddress: null };
    }

    if (typeof dto.lat !== 'number' || typeof dto.lng !== 'number' || Number.isNaN(dto.lat) || Number.isNaN(dto.lng)) {
      this.logger.error(`Invalid coordinates for location resolution: lat=${dto.lat}, lng=${dto.lng}`);
      return { locationName: '', subCounty: null, district: null, formattedAddress: null };
    }

    const url =
      `https://maps.googleapis.com/maps/api/geocode/json?latlng=${dto.lat},${dto.lng}&key=${apiKey}`;

    try {
      const response = await lastValueFrom(this.httpService.get(url));
      const data: any = response?.data ?? {};
      const status: string | undefined = data.status;
      const results: any[] = data.results ?? [];

      if (status !== 'OK') {
        this.logger.error(
          `Google reverse-geocode failed: status=${status} message=${data.error_message ?? 'none'} for lat=${dto.lat},lng=${dto.lng}`,
        );
        return { locationName: '', subCounty: null, district: null, formattedAddress: null };
      }

      if (results.length === 0) {
        this.logger.warn(`Google reverse-geocode returned no results for lat=${dto.lat},lng=${dto.lng}`);
        return { locationName: '', subCounty: null, district: null, formattedAddress: null };
      }

      const top = results[0];
      const formattedAddress: string = top.formatted_address ?? '';
      let subCounty: string | null = null;
      let district: string | null = null;
      let locationName = '';

      for (const component of top.address_components ?? []) {
        const types: string[] = component.types ?? [];
        if (types.includes('sublocality') || types.includes('sublocality_level_1')) {
          subCounty = component.long_name;
        }
        if (types.includes('administrative_area_level_1')) {
          district = component.long_name;
        }
      }

      locationName = subCounty ?? district ?? formattedAddress.split(',')[0] ?? '';

      return { locationName, subCounty, district, formattedAddress };
    } catch (error) {
      this.logger.error(`Failed to resolve location for ${dto.lat},${dto.lng}: ${error}`);
      return { locationName: '', subCounty: null, district: null, formattedAddress: null };
    }
  }

  private computeBookingState(property: PropertyEntity): BookingState | null {
    const viewers = property.allowedViewers || [];
    // Only consider viewers with successful transaction status (not pending)
    const successfulViewers = viewers.filter(v => {
      const status = (v.status || '').toLowerCase();
      return status === 'success' || status === 'completed' || status === 'paid';
    });
    const isBooked = successfulViewers.length > 0;
    const latestBooking = successfulViewers.reduce<AllowedViewer | null>((latest, viewer) => {
      if (!viewer || !viewer.date) return latest;
      if (!latest || new Date(viewer.date) > new Date(latest.date)) return viewer;
      return latest;
    }, null);

    return {
      isBooked,
      bookingCount: successfulViewers.length,
      latestBookingDate: latestBooking?.date,
    };
  }

  serializeProperty(p: PropertyEntity, geo: GeoSpatialField | null) {
    return {
      id: p.id,
      title: p.title,
      description: p.description,
      propertyType: p.propertyType,
      listingKind: this.normalizeListingKind(p.listingKind),
      bedrooms: p.bedrooms ?? null,
      bathrooms: p.bathrooms ?? null,
      measurement: p.measurement ?? null,
      areaSqm: p.areaSqm ?? null,
      hasVideoTour: this.hasVideoTour(p),
      location: p.location,
      brokersUniqueCode: p.brokersUniqueCode,
      subCounty: p.subCounty ?? null,
      district: p.district ?? null,
      isAvailable: p.isAvailable,
      showOnLandingPage: p.showOnLandingPage ?? true,
      createdAt: p.createdAt,
      updatedAt: p.updatedAt,
      photoCount: p.photoCount,
      videoCount: p.videoCount,
      postgisSpatialField: geo ? JSON.stringify(geo) : null,
      imageUrl: p.imageUrl ?? [],
      videoUrl: p.videoUrl ?? [],
      price: p.price,
      brokerBookingFee: p.brokerBookingFee,
      brokerBrandName: p.brokerBrandName,
      bookingState: this.computeBookingState(p),
    };
  }

  private identityFromDto(dto: { deviceId?: string | null; customerId?: string | null; sessionToken?: string | null }): { deviceId: string | null; customerId: string | null } {
    const deviceId = String(dto.deviceId || dto.sessionToken || '').trim() || null;
    const customerId = String(dto.customerId || '').trim() || null;
    return { deviceId, customerId };
  }

  private async recordViewSafely(dto: { propertyId: string; deviceId?: string | null; customerId?: string | null; source?: string | null }): Promise<void> {
    if (!this.activityService) return;
    try {
      await this.activityService.recordView(dto);
    } catch (err) {
      this.logger.warn(`Failed to record property view: ${(err as Error).message}`);
    }
  }

  private searchPreferenceFromDto(dto: any): Preference {
    const normalizedKind = this.normalizeListingKind(dto.listingKind);
    const locationText = String(dto.location || '').trim();
    const hasPoint = dto.lat != null && dto.lng != null && (dto.lat !== 0 || dto.lng !== 0 || dto.hasLocationPoint === true);
    const propertyTypes = dto.propertyType ? [String(dto.propertyType).trim()].filter(Boolean) : undefined;
    const areas = [dto.subCounty, dto.location].map((v: unknown) => String(v || '').trim()).filter(Boolean);
    const requestedRadius = Number(dto.radiusKm || dto.radius) > 0 ? Number(dto.radiusKm || dto.radius) : undefined;
    const rawKind = String(dto.listingKind ?? dto.listingType ?? '').trim();

    return {
      listingType: normalizedKind,
      // Only an explicit rent/sale selection from the search filters is a hard
      // constraint; the normalizeListingKind default is a scoring fallback.
      requestedListingType: rawKind.length > 0,
      currency: 'UGX',
      propertyTypes,
      candidatePropertyTypes: propertyTypes,
      budgetMin: Number(dto.minPrice) > 0 ? Number(dto.minPrice) : undefined,
      budgetMax: Number(dto.maxPrice) > 0 ? Number(dto.maxPrice) : undefined,
      candidateMinPrice: Number(dto.minPrice) > 0 ? Number(dto.minPrice) : undefined,
      candidateMaxPrice: Number(dto.maxPrice) > 0 ? Number(dto.maxPrice) : undefined,
      location: hasPoint
        ? {
            lat: Number(dto.lat),
            lon: Number(dto.lng),
            radiusKm: requestedRadius,
            explicitRadius: requestedRadius != null,
            areas: areas.length ? areas : undefined,
            district: dto.district || undefined,
            city: dto.location || dto.district || undefined,
          }
        : areas.length || dto.district || dto.location
          ? {
              areas: areas.length ? areas : undefined,
              district: dto.district || undefined,
              city: dto.district || dto.location || undefined,
              radiusKm: requestedRadius,
              explicitRadius: requestedRadius != null,
            }
          : undefined,
      query: dto.query ? String(dto.query) : undefined,
      candidateLocationText: locationText || undefined,
      candidateBrokerBrandName: dto.brokerBrandName || undefined,
      candidateBrokerCode: dto.brokerCode || undefined,
      requireVideoTour: dto.hasVideoTour === true || dto.hasVideoTour === 'true' ? true : undefined,
      excludeIds: Array.isArray(dto.excludeIds) ? dto.excludeIds.map(String) : undefined,
      deviceId: dto.deviceId || null,
      customerId: dto.customerId || null,
    };
  }

  private async recommendedEntitiesForDto(
    dto: any,
    opts: { page?: number; limit?: number; extraPreference?: Partial<Preference> } = {},
  ): Promise<{
    results: Array<{ entity: PropertyEntity; listing: ReturnType<typeof toListing>; score: number; breakdown: Record<string, number>; reasons: Array<{ code: string; tone: string; text: string }> }>;
    total: number;
  } | null> {
    const identity = this.identityFromDto(dto);
    if (!this.matching || (!identity.deviceId && !identity.customerId && !(dto as any).personalize)) return null;
    // Engine switched off in the admin dashboard: skip personalization entirely
    // so these endpoints fall back to their direct (newest-first) queries
    // instead of returning an empty "personalized" page.
    if (!(await this.matching.isEnabled())) return null;
    const limit = Math.max(1, Math.min(50, Number(opts.limit ?? dto.limit) || 10));
    const page = Math.max(1, Number(opts.page ?? dto.page) || 1);
    const pref = { ...this.searchPreferenceFromDto(dto), ...(opts.extraPreference ?? {}) };
    try {
      const result = await this.matching.recommendEntities(pref, {
        deviceId: identity.deviceId,
        customerId: identity.customerId,
        personalize: Boolean(identity.deviceId || identity.customerId),
        limit,
        offset: (page - 1) * limit,
      });
      // `total` must reflect what actually cleared the admin's minScore floor;
      // reporting the pre-threshold candidate count made the setting look inert.
      return { results: result.results, total: result.page.passedThreshold };
    } catch (err) {
      this.logger.warn(`Recommendation ranking failed, falling back to direct query: ${(err as Error).message}`);
      return null;
    }
  }

  private async enrichPropertyRows(
    properties: PropertyEntity[],
    opts: { lat?: number; lng?: number; distanceFrom?: GeoSpatialField | null } = {},
  ): Promise<Array<Record<string, unknown>>> {
    const brokerCodes = [...new Set(properties.map((p) => p.brokersUniqueCode))].filter(Boolean);
    const brokerPropertyCounts: Record<string, number> = {};
    if (brokerCodes.length > 0) {
      const counts = await this.propertyRepo
        .createQueryBuilder('property')
        .select('property.brokersUniqueCode', 'brokerCode')
        .addSelect('COUNT(*)', 'count')
        .where('property.brokersUniqueCode IN (:...codes)', { codes: brokerCodes })
        .groupBy('property.brokersUniqueCode')
        .getRawMany();
      for (const row of counts) {
        brokerPropertyCounts[row.brokerCode] = Number(row.count);
      }
    }

    return properties.map((p) => {
      const geo = p.postgis_spatial_field;
      const distance =
        opts.lat != null && opts.lng != null && geo
          ? this.haversineDistance(Number(opts.lat), Number(opts.lng), geo.lat, geo.lng)
          : opts.distanceFrom && geo
            ? this.haversineDistance(opts.distanceFrom.lat, opts.distanceFrom.lng, geo.lat, geo.lng)
            : null;
      return {
        ...this.serializeProperty(p, geo),
        distanceKm: distance != null ? Math.round(distance * 100) / 100 : null,
        totalBrokerProperties: brokerPropertyCounts[p.brokersUniqueCode] || 0,
      };
    });
  }

  // Deliberately unfiltered and unpaginated: this feeds the storefront's filter
  // dropdowns, which must list every available option regardless of the active
  // filters. propertyType is included so locations and types come from one call.
  async getPropertyLocations(): Promise<{ locations: Array<{ propertyId: string; title: string; location: string; postgisSpatialField: string | null; brokerCode: string; propertyType: string }> }> {
    try {
      const properties = await this.propertyRepo.find({
        where: { showOnLandingPage: true },
        select: { id: true, title: true, location: true, postgis_spatial_field: true, brokersUniqueCode: true, propertyType: true, showOnLandingPage: true } as FindOptionsSelect<PropertyEntity>,
      });

      return {
        locations: properties.map(p => ({
          propertyId: p.id,
          title: p.title,
          location: p.location,
          postgisSpatialField: p.postgis_spatial_field ? JSON.stringify(p.postgis_spatial_field) : null,
          brokerCode: p.brokersUniqueCode,
          propertyType: p.propertyType,
          showOnLandingPage: p.showOnLandingPage ?? true,
        })),
      };
    } catch (err) {
      this.logger.error('Failed to get property locations:', err);
      throw err;
    }
  }

  async getBrokerBookings(brokerCode: string): Promise<{ bookings: Array<BrokerBookingRow> }> {
    try {
      const properties = await this.propertyRepo.find({
        where: { brokersUniqueCode: brokerCode },
      });

      const bookings: Array<BrokerBookingRow> = [];
      for (const property of properties) {
        const viewers = property.allowedViewers || [];
        for (const viewer of viewers) {
          if (viewer && viewer.customerPhone) {
            bookings.push({
              id: viewer.transactionId || `${property.id}-${viewer.customerPhone}`,
              propertyId: property.id,
              propertyTitle: property.title,
              customerName: viewer.customerName || 'Unknown',
              customerPhone: viewer.customerPhone,
              customerEmail: viewer.customerEmail || '',
              date: viewer.date || property.createdAt.toISOString(),
              status: viewer.status || 'booked',
              amount: viewer.amount || 0,
              transactionCode: viewer.transactionCode || '',
              bookingCode: viewer.bookingCode || '',
              escrowEnabled: !!viewer.escrowEnabled,
              escrowAmount: Number(viewer.escrowAmount) || 0,
              fundsReleased: !!viewer.fundsReleased,
              fundsReversed: !!viewer.fundsReversed,
              escrowEndsAt: viewer.escrowEndsAt || '',
            });
          }
        }
      }

      return { bookings };
    } catch (err) {
      this.logger.error(`Failed to get broker bookings for ${brokerCode}:`, err);
      throw err;
    }
  }

  async getRecentSearches(dto: { customerId: string; limit?: number }): Promise<{ searches: Array<{ id: string; query: string; location: string; radius: number; propertyType: string; createdAt: Date }> }> {
    try {
      const limit = Number(dto.limit) || 10;
      const searches = await this.searchRepo.find({
        where: { customerId: dto.customerId },
        order: { createdAt: 'DESC' },
        take: limit,
      });

      return {
        searches: searches.map(s => ({
          id: s.id,
          query: s.query,
          location: s.location,
          radius: s.radius,
          propertyType: s.propertyType,
          createdAt: s.createdAt,
        })),
      };
    } catch (err) {
      this.logger.error(`Failed to get recent searches for customer ${dto.customerId}:`, err);
      throw err;
    }
  }

  async findNearbyProperties(dto: FindNearbyDto): Promise<{ properties: Array<{ id: string; title: string; description: string; propertyType: string; listingKind: string; bedrooms: number | null; bathrooms: number | null; measurement: string | null; areaSqm: number | null; hasVideoTour: boolean; location: string; brokersUniqueCode: string; isAvailable: boolean; createdAt: Date; photoCount: number; videoCount: number; postgisSpatialField: string | null; imageUrl: string[]; videoUrl: string[]; distanceKm: number | null }>; total: number }> {
    try {
      const page = Number(dto.page) || 1;
      const limit = Number(dto.limit) || 10;
      const radiusKm = dto.radiusKm || 10;
      const earthRadius = 6371;
      const ranked = await this.recommendedEntitiesForDto({ ...dto, radiusKm }, { page, limit });
      if (ranked) {
        const properties = await this.enrichPropertyRows(ranked.results.map((r) => r.entity), { lat: dto.lat, lng: dto.lng });
        return { properties, total: ranked.total || properties.length };
      }

      const query = this.propertyRepo
        .createQueryBuilder('property')
        .where('property.isAvailable = :isAvailable', { isAvailable: true })
        // Public surface: listings flagged hidden by the broker never appear.
        .andWhere('property.showOnLandingPage = :showOnLandingPage', { showOnLandingPage: true });

      if (dto.propertyType) {
        query.andWhere('property.propertyType ILIKE :propertyType', { propertyType: dto.propertyType });
      }

            if (dto.listingKind) {
        const listingKind = this.normalizeListingKind(dto.listingKind);
        query.andWhere(
          `LOWER(property.listingKind) = :listingKind${listingKind === 'rent' ? ' OR property.listingKind IS NULL' : ''}`,
          { listingKind },
        );
      }

      if (dto.hasVideoTour === true) {
        query.andWhere(`property.videoUrl IS NOT NULL AND CASE WHEN jsonb_typeof((property.videoUrl)::jsonb) = 'array' THEN jsonb_array_length((property.videoUrl)::jsonb) ELSE 0 END > 0`);
      }

      query.andWhere(
        `(${earthRadius} * acos(cos(radians(:lat)) * cos(radians((property.postgis_spatial_field->>'lat')::numeric)) * cos(radians((property.postgis_spatial_field->>'lng')::numeric) - radians(:lng)) + sin(radians(:lat)) * sin(radians((property.postgis_spatial_field->>'lat')::numeric)))) <= :radius`,

        { lat: dto.lat, lng: dto.lng, radius: radiusKm }
      );

      query.orderBy('property.createdAt', 'DESC');
      query.skip((page - 1) * limit);
      query.take(limit);

      const [properties, total] = await query.getManyAndCount();

      const brokerCodes = [...new Set(properties.map(p => p.brokersUniqueCode))];
      const brokerPropertyCounts: Record<string, number> = {};
      if (brokerCodes.length > 0) {
        const counts = await this.propertyRepo.createQueryBuilder('property')
          .select('property.brokersUniqueCode', 'brokerCode')
          .addSelect('COUNT(*)', 'count')
          .where('property.brokersUniqueCode IN (:...codes)', { codes: brokerCodes })
          .groupBy('property.brokersUniqueCode')
          .getRawMany();
        for (const row of counts) {
          brokerPropertyCounts[row.brokerCode] = Number(row.count);
        }
      }

      return {
        properties: properties.map(p => {
          const geo = p.postgis_spatial_field;
          const distance = geo ? this.haversineDistance(dto.lat, dto.lng, geo.lat, geo.lng) : null;
          return {
            id: p.id,
            title: p.title,
            description: p.description,
            propertyType: p.propertyType,
            listingKind: this.normalizeListingKind(p.listingKind),
            bedrooms: p.bedrooms ?? null,
            bathrooms: p.bathrooms ?? null,
            measurement: p.measurement ?? null,
            areaSqm: p.areaSqm ?? null,
            hasVideoTour: this.hasVideoTour(p),
            location: p.location,
            brokersUniqueCode: p.brokersUniqueCode,
            isAvailable: p.isAvailable,
            showOnLandingPage: p.showOnLandingPage ?? true,
            createdAt: p.createdAt,
            photoCount: p.photoCount,
            videoCount: p.videoCount,
            postgisSpatialField: geo ? JSON.stringify(geo) : null,
            imageUrl: p.imageUrl,
            videoUrl: p.videoUrl,
            distanceKm: distance ? Math.round(distance * 100) / 100 : null,
            bookingState: this.computeBookingState(p),
            totalBrokerProperties: brokerPropertyCounts[p.brokersUniqueCode] || 0,
          };
        }),
        total,
      };
    } catch (err) {
      this.logger.error(`Failed to find nearby properties for lat=${dto.lat}, lng=${dto.lng}:`, err);
      throw err;
    }
  }

  async searchProperties(dto: { customerId: string; deviceId?: string | null; query?: string; location?: string; radius?: number; propertyType?: string; listingKind?: string; hasVideoTour?: boolean; subCounty?: string; district?: string; minPrice?: number; maxPrice?: number; page?: number; limit?: number; lat?: number; lng?: number; radiusKm?: number; brokerBrandName?: string }): Promise<{ properties: Array<{ id: string; title: string; description: string; propertyType: string; listingKind: string; bedrooms: number | null; bathrooms: number | null; measurement: string | null; areaSqm: number | null; hasVideoTour: boolean; location: string; brokersUniqueCode: string; isAvailable: boolean; createdAt: Date; updatedAt?: Date; photoCount: number; videoCount: number; postgisSpatialField: string | null; imageUrl: string[]; videoUrl: string[]; price: number; brokerBookingFee: number; bookingState: BookingState | null; distanceKm?: number | null }>; total: number }> {
    try {
      const page = Number(dto.page) || 1;
      const limit = Number(dto.limit) || 12;
      const ranked = await this.recommendedEntitiesForDto(dto, { page, limit });

      if (ranked) {
        const properties = await this.enrichPropertyRows(ranked.results.map((r) => r.entity), { lat: dto.lat, lng: dto.lng });
        this.recordSearch({
          customerId: dto.customerId,
          deviceId: dto.deviceId,
          query: dto.query,
          location: dto.location,
          radius: dto.radius,
          propertyType: dto.propertyType,
          listingKind: dto.listingKind,
          hasVideoTour: dto.hasVideoTour,
          subCounty: dto.subCounty,
          district: dto.district,
          minPrice: dto.minPrice,
          maxPrice: dto.maxPrice,
          filters: {
            query: dto.query,
            location: dto.location,
            radius: dto.radius,
            propertyType: dto.propertyType,
            listingKind: dto.listingKind,
            hasVideoTour: dto.hasVideoTour,
            subCounty: dto.subCounty,
            district: dto.district,
            minPrice: dto.minPrice,
            maxPrice: dto.maxPrice,
            lat: dto.lat,
            lng: dto.lng,
            radiusKm: dto.radiusKm,
          },
          resultPropertyIds: properties.map((p) => String(p.id)),
          resultCount: ranked.total,
        }).catch((err) => this.logger.warn(`Failed to record search: ${(err as Error).message}`));
        return { properties, total: ranked.total || properties.length };
      }

      const qb = this.propertyRepo.createQueryBuilder('property')
        .where('property.isAvailable = :isAvailable', { isAvailable: true })
        .andWhere('property.showOnLandingPage = :showOnLandingPage', { showOnLandingPage: true });

      if (dto.query) {
        qb.andWhere(
          `(property.title ILIKE :query OR property.location ILIKE :query OR property.description ILIKE :query OR property.propertyType ILIKE :query OR property.brokerBrandName ILIKE :query)`,
          { query: `%${dto.query}%` },
        );
      }

      if (dto.location) {
        qb.andWhere('property.location ILIKE :location', { location: `%${dto.location}%` });
      }

      if (dto.brokerBrandName) {
        qb.andWhere('property.brokerBrandName ILIKE :brokerBrandName', { brokerBrandName: `%${dto.brokerBrandName}%` });
      }

      if (dto.propertyType) {
        qb.andWhere('property.propertyType ILIKE :propertyType', { propertyType: dto.propertyType });
      }

      if (dto.listingKind) {
        const listingKind = this.normalizeListingKind(dto.listingKind);
        qb.andWhere(
          `LOWER(property.listingKind) = :listingKind${listingKind === 'rent' ? ' OR property.listingKind IS NULL' : ''}`,
          { listingKind },
        );
      }

      if (dto.hasVideoTour === true) {
        qb.andWhere(`property.videoUrl IS NOT NULL AND CASE WHEN jsonb_typeof((property.videoUrl)::jsonb) = 'array' THEN jsonb_array_length((property.videoUrl)::jsonb) ELSE 0 END > 0`);
      }

      if (dto.subCounty) {
        qb.andWhere('property.subCounty ILIKE :subCounty', { subCounty: `%${dto.subCounty}%` });
      }

      if (dto.district) {
        qb.andWhere('property.district ILIKE :district', { district: `%${dto.district}%` });
      }

      if (dto.minPrice != null || dto.maxPrice != null) {
        const minPrice = Number(dto.minPrice ?? 0);
        const maxPrice = Number(dto.maxPrice ?? Number.MAX_SAFE_INTEGER);
        qb.andWhere('property.price >= :minPrice', { minPrice });
        qb.andWhere('property.price <= :maxPrice', { maxPrice });
      }

      if (dto.lat != null && dto.lng != null && dto.radiusKm) {
        const earthRadius = 6371;
        qb.andWhere(
          `(${earthRadius} * acos(cos(radians(:lat)) * cos(radians((property.postgis_spatial_field->>'lat')::numeric)) * cos(radians((property.postgis_spatial_field->>'lng')::numeric) - radians(:lng)) + sin(radians(:lat)) * sin(radians((property.postgis_spatial_field->>'lat')::numeric)))) <= :radius`,
          { lat: dto.lat, lng: dto.lng, radius: dto.radiusKm }
        );
      }

      qb.orderBy('property.createdAt', 'DESC');
      qb.skip((page - 1) * limit);
      qb.take(limit);

      const [properties, total] = await qb.getManyAndCount();

      const brokerCodes = [...new Set(properties.map(p => p.brokersUniqueCode))];
      const brokerPropertyCounts: Record<string, number> = {};
      if (brokerCodes.length > 0) {
        const counts = await this.propertyRepo.createQueryBuilder('property')
          .select('property.brokersUniqueCode', 'brokerCode')
          .addSelect('COUNT(*)', 'count')
          .where('property.brokersUniqueCode IN (:...codes)', { codes: brokerCodes })
          .groupBy('property.brokersUniqueCode')
          .getRawMany();
        for (const row of counts) {
          brokerPropertyCounts[row.brokerCode] = Number(row.count);
        }
      }

      const result = {
        properties: properties.map(p => {
          const geo = p.postgis_spatial_field;
          const distance = dto.lat != null && dto.lng != null && geo ? this.haversineDistance(dto.lat, dto.lng, geo.lat, geo.lng) : null;
          return {
            id: p.id,
            title: p.title,
            description: p.description,
            propertyType: p.propertyType,
            listingKind: this.normalizeListingKind(p.listingKind),
            bedrooms: p.bedrooms ?? null,
            bathrooms: p.bathrooms ?? null,
            measurement: p.measurement ?? null,
            areaSqm: p.areaSqm ?? null,
            hasVideoTour: this.hasVideoTour(p),
            location: p.location,
            brokersUniqueCode: p.brokersUniqueCode,
            isAvailable: p.isAvailable,
            showOnLandingPage: p.showOnLandingPage ?? true,
            subCounty: p.subCounty ?? null,
            district: p.district ?? null,
            createdAt: p.createdAt,
            updatedAt: p.updatedAt,
            photoCount: p.photoCount,
            videoCount: p.videoCount,
            postgisSpatialField: geo ? JSON.stringify(geo) : null,
            imageUrl: p.imageUrl,
            videoUrl: p.videoUrl,
            price: p.price,
            brokerBookingFee: p.brokerBookingFee,
            brokerBrandName: p.brokerBrandName,
            bookingState: this.computeBookingState(p),
            distanceKm: distance ? Math.round(distance * 100) / 100 : null,
            totalBrokerProperties: brokerPropertyCounts[p.brokersUniqueCode] || 0,
          };
        }),
        total,
      };

      this.recordSearch({
        customerId: dto.customerId,
        deviceId: dto.deviceId,
        query: dto.query,
        location: dto.location,
        radius: dto.radius,
        propertyType: dto.propertyType,
        listingKind: dto.listingKind,
        hasVideoTour: dto.hasVideoTour,
        subCounty: dto.subCounty,
        district: dto.district,
        minPrice: dto.minPrice,
        maxPrice: dto.maxPrice,
        filters: {
          query: dto.query,
          location: dto.location,
          radius: dto.radius,
          propertyType: dto.propertyType,
          listingKind: dto.listingKind,
          hasVideoTour: dto.hasVideoTour,
          subCounty: dto.subCounty,
          district: dto.district,
          minPrice: dto.minPrice,
          maxPrice: dto.maxPrice,
          lat: dto.lat,
          lng: dto.lng,
          radiusKm: dto.radiusKm,
        },
        resultPropertyIds: properties.map(p => p.id),
        resultCount: total,
      }).catch((err) => {
        this.logger.warn(`Failed to record search: ${(err as Error).message}`);
      });

      return result;
    } catch (err) {
      this.logger.error(`Failed to search properties:`, err);
      throw err;
    }
  }

  async trackNearbyProperties(dto: { customerId: string; lat: number; lng: number; radiusKm: number; propertyType?: string }): Promise<{ success: boolean; channel: string }> {
    try {
      const channelName = 'nearby_property_updates';
      const propertyType = String(dto.propertyType || '').trim();

      await this.redis.hset(this.nearbyRegistryKey, `${dto.customerId}|${propertyType}`, JSON.stringify({
        customerId: dto.customerId,
        propertyType,
        radius: Number(dto.radiusKm) || 0,
        lat: Number(dto.lat),
        lng: Number(dto.lng),
        updatedAt: Date.now(),
      }));

      return {
        success: true,
        channel: channelName,
      };
    } catch (err) {
      this.logger.error(`Failed to track nearby properties for customer ${dto.customerId}:`, err);
      throw err;
    }
  }

    async getCustomerProperties(dto: { customerId: string; deviceId?: string | null; page: number; limit: number; lat?: number; lng?: number; radiusKm?: number; propertyType?: string; listingKind?: string; hasVideoTour?: boolean; minPrice?: number; maxPrice?: number; location?: string; brokerCode?: string; brokerBrandName?: string; subCounty?: string; district?: string; fromDate?: string; toDate?: string }): Promise<{ properties: Array<{ id: string; title: string; description: string; propertyType: string; listingKind: string; bedrooms: number | null; bathrooms: number | null; measurement: string | null; areaSqm: number | null; hasVideoTour: boolean; location: string; brokersUniqueCode: string; isAvailable: boolean; createdAt: Date; photoCount: number; videoCount: number; postgisSpatialField: string | null; imageUrl: string[]; videoUrl: string[]; distanceKm: number | null; bookingState: any; totalBrokerProperties: number }>; total: number }> {

  
    this.logger.log(`Getting customer properties for customer ${dto.customerId}`);
    this.logger.log(`Page: ${dto.page}, Limit: ${dto.limit}`);
    this.logger.log(`Lat: ${dto.lat}, Lng: ${dto.lng}, RadiusKm: ${dto.radiusKm}`);
    this.logger.log(`PropertyType: ${dto.propertyType}, MinPrice: ${dto.minPrice}, MaxPrice: ${dto.maxPrice}`);
    this.logger.log(`Location: ${dto.location}, BrokerCode: ${dto.brokerCode}, BrokerBrandName: ${dto.brokerBrandName}`);
    this.logger.log(`SubCounty: ${dto.subCounty}, District: ${dto.district}, FromDate: ${dto.fromDate}, ToDate: ${dto.toDate}`);
    
    try {
      const page = Number(dto.page) || 1;
      const limit = Number(dto.limit) || 10;
      const ranked = dto.fromDate || dto.toDate
        ? null
        : await this.recommendedEntitiesForDto(dto, { page, limit });

      if (ranked) {
        const properties = await this.enrichPropertyRows(ranked.results.map((r) => r.entity), { lat: dto.lat, lng: dto.lng });
        const hasFilter = [
          dto.brokerCode, dto.brokerBrandName, dto.subCounty, dto.district,
          dto.minPrice, dto.maxPrice, dto.lat, dto.lng, dto.radiusKm,
          dto.propertyType, dto.listingKind, dto.hasVideoTour, dto.location,
        ].some((v) => v !== undefined && v !== '');

        if (hasFilter) {
          await this.recordSearch({
            customerId: dto.customerId,
            deviceId: dto.deviceId,
            query: dto.propertyType || '',
            location: dto.location || '',
            radius: dto.radiusKm,
            propertyType: dto.propertyType || '',
            listingKind: dto.listingKind,
            hasVideoTour: dto.hasVideoTour,
            filters: {
              brokerCode: dto.brokerCode,
              brokerBrandName: dto.brokerBrandName,
              subCounty: dto.subCounty,
              district: dto.district,
              minPrice: dto.minPrice,
              maxPrice: dto.maxPrice,
              lat: dto.lat,
              lng: dto.lng,
              radiusKm: dto.radiusKm,
              listingKind: dto.listingKind,
              hasVideoTour: dto.hasVideoTour,
            },
            resultPropertyIds: properties.map((p) => String(p.id)),
            resultCount: ranked.total,
            minPrice: dto.minPrice,
            maxPrice: dto.maxPrice,
            subCounty: dto.subCounty,
            district: dto.district,
          });
        }
        return { properties, total: ranked.total || properties.length };
      }

      let query = this.propertyRepo.createQueryBuilder('property')
        .where('property.isAvailable = :isAvailable', { isAvailable: true })
        .andWhere('property.showOnLandingPage = :showOnLandingPage', { showOnLandingPage: true });

      if (dto.propertyType) {
        query = query.andWhere('property.propertyType ILIKE :propertyType', { propertyType: dto.propertyType });
      }

      if (dto.listingKind) {
        const listingKind = this.normalizeListingKind(dto.listingKind);
        query = query.andWhere(
          `LOWER(property.listingKind) = :listingKind${listingKind === 'rent' ? ' OR property.listingKind IS NULL' : ''}`,
          { listingKind },
        );
      }

      if (dto.hasVideoTour === true) {
        query = query.andWhere(`property.videoUrl IS NOT NULL AND CASE WHEN jsonb_typeof((property.videoUrl)::jsonb) = 'array' THEN jsonb_array_length((property.videoUrl)::jsonb) ELSE 0 END > 0`);
      }

      if (dto.location) {
        query = query.andWhere('property.location ILIKE :location', { location: `%${dto.location}%` });
      }

      if (dto.brokerCode) {
        query = query.andWhere('property.brokersUniqueCode = :brokerCode', { brokerCode: dto.brokerCode });
      }

      if (dto.brokerBrandName) {
        query = query.andWhere('property.brokerBrandName ILIKE :brokerBrandName', { brokerBrandName: `%${dto.brokerBrandName}%` });
      }

      if (dto.subCounty) {
        query = query.andWhere('property.subCounty ILIKE :subCounty', { subCounty: `%${dto.subCounty}%` });
      }

      if (dto.district) {
        query = query.andWhere('property.district ILIKE :district', { district: `%${dto.district}%` });
      }

      if (dto.fromDate) {
        const from = new Date(dto.fromDate);
        from.setUTCHours(0, 0, 0, 0);
        query = query.andWhere('property.createdAt >= :fromDate', { fromDate: from });
      }

      if (dto.toDate) {
        const to = new Date(dto.toDate);
        to.setUTCHours(23, 59, 59, 999);
        query = query.andWhere('property.createdAt <= :toDate', { toDate: to });
      }

      if (dto.minPrice != null) {
        query = query.andWhere('property.price >= :minPrice', { minPrice: dto.minPrice });
      }

      if (dto.maxPrice != null) {
        query = query.andWhere('property.price <= :maxPrice', { maxPrice: dto.maxPrice });
      }

      if (dto.lat != null && dto.lng != null) {
        const radiusKm = dto.radiusKm || 10;
        const earthRadius = 6371;
        query = query.andWhere(
          `(${earthRadius} * acos(cos(radians(:lat)) * cos(radians((property.postgis_spatial_field->>'lat')::numeric)) * cos(radians((property.postgis_spatial_field->>'lng')::numeric) - radians(:lng)) + sin(radians(:lat)) * sin(radians((property.postgis_spatial_field->>'lat')::numeric)))) <= :radius`,
          { lat: dto.lat, lng: dto.lng, radius: radiusKm }
        );
        query = query.orderBy('property.createdAt', 'DESC');
      } else {
        query = query.orderBy('property.createdAt', 'DESC');
      }

      query = query.skip((page - 1) * limit).take(limit);

      const [properties, total] = await query.getManyAndCount();

      const brokerCodes = [...new Set(properties.map(p => p.brokersUniqueCode))];
      const brokerPropertyCounts: Record<string, number> = {};
      if (brokerCodes.length > 0) {
        const counts = await this.propertyRepo.createQueryBuilder('property')
          .select('property.brokersUniqueCode', 'brokerCode')
          .addSelect('COUNT(*)', 'count')
          .where('property.brokersUniqueCode IN (:...codes)', { codes: brokerCodes })
          .groupBy('property.brokersUniqueCode')
          .getRawMany();
        for (const row of counts) {
          brokerPropertyCounts[row.brokerCode] = Number(row.count);
        }
      }

      const hasFilter = [
        dto.brokerCode, dto.brokerBrandName, dto.subCounty, dto.district,
        dto.minPrice, dto.maxPrice, dto.fromDate, dto.toDate,
        dto.lat, dto.lng, dto.radiusKm, dto.propertyType, dto.listingKind,
        dto.hasVideoTour, dto.location,
      ].some(v => v !== undefined && v !== '');

      if (hasFilter) {
        await this.recordSearch({
          customerId: dto.customerId,
          deviceId: dto.deviceId,
          query: dto.propertyType || '',
          location: dto.location || '',
          radius: dto.radiusKm,
          propertyType: dto.propertyType || '',
          listingKind: dto.listingKind,
          hasVideoTour: dto.hasVideoTour,
          filters: {
            brokerCode: dto.brokerCode,
            brokerBrandName: dto.brokerBrandName,
            subCounty: dto.subCounty,
            district: dto.district,
            minPrice: dto.minPrice,
            maxPrice: dto.maxPrice,
            fromDate: dto.fromDate,
            toDate: dto.toDate,
            lat: dto.lat,
            lng: dto.lng,
            radiusKm: dto.radiusKm,
            listingKind: dto.listingKind,
            hasVideoTour: dto.hasVideoTour,
          },
          resultPropertyIds: properties.map(p => p.id),
          resultCount: total,
          minPrice: dto.minPrice,
          maxPrice: dto.maxPrice,
          subCounty: dto.subCounty,
          district: dto.district,
        });
      }

      return {
        properties: properties.map(p => {
          const geo = p.postgis_spatial_field;
          const distance = geo && dto.lat != null && dto.lng != null ? this.haversineDistance(dto.lat, dto.lng, geo.lat, geo.lng) : null;
          return {
            ...this.serializeProperty(p, geo),
            distanceKm: distance ? Math.round(distance * 100) / 100 : null,
            totalBrokerProperties: brokerPropertyCounts[p.brokersUniqueCode] || 0,
          };
        }),
        total,
      };
    } catch (err) {
      this.logger.error(`Failed to get customer properties for customer ${dto.customerId}:`, err);
      throw err;
    }
  }

   async initiatePropertyAccessPayment(dto: { customerId: string; brokerCode: string; propertyId?: string; amount: number; customerEmail?: string; customerPhone?: string; customerName?: string; careerExamples?: string }): Promise<{ success: boolean; message: string; referenceNumber?: string; transactionId?: string }> {
    this.logger.log(`[access-payment] START brokerCode=${dto.brokerCode} amount=${dto.amount} propertyId=${dto.propertyId ?? 'none'} customerId=${dto.customerId}`);
    // No session validation needed - customerId comes from JWT

    this.logger.log(`[access-payment] checking existing access for customerId=${dto.customerId} brokerCode=${dto.brokerCode}`);
    const existingAccess = await this.accessRepo.findOne({
      where: { customerId: dto.customerId, brokerCode: dto.brokerCode, paymentStatus: 'SUCCESS' },
    });
    this.logger.log(`[access-payment] existingAccess check done found=${!!existingAccess}`);

    if (existingAccess) {
      this.logger.log(`[access-payment] access already granted, returning early`);
      return {
        success: true,
        message: 'Access already granted',
        transactionId: existingAccess.transactionId,
        referenceNumber: existingAccess.transactionCode,
      };
    }

    this.logger.log(`[access-payment] calling GetBrokerByCode brokerCode=${dto.brokerCode}`);
    const broker = await firstValueFrom(
      this.brokerClient.getService('BrokerService').GetBrokerByCode({ brokerCode: dto.brokerCode }).pipe(
        timeout(5000),
      ),
    );
    this.logger.log(`[access-payment] GetBrokerByCode raw response=${JSON.stringify(broker)}`);
    const brokerData = broker?.broker || broker;
    this.logger.log(`[access-payment] GetBrokerByCode result found=${!!brokerData?.brokerCode} brokerCode=${brokerData?.brokerCode}`);
    if (!brokerData || !brokerData.brokerCode) {
      throw new BadRequestException('Broker not found');
    }

    const subscriptionTier = brokerData.subscriptionTier || 'prop';
    const subscriptionExpiresAt = brokerData.subscriptionExpiresAt ? new Date(brokerData.subscriptionExpiresAt) : null;
    if (subscriptionTier !== 'prop' && subscriptionExpiresAt && subscriptionExpiresAt < new Date()) {
      throw new BadRequestException(`Property access payment unavailable because the broker's ${subscriptionTier} subscription has expired.`);
    }

    const referenceNumber = `TXN-${Date.now()}-${Math.random().toString(36).substring(2, 8).toUpperCase()}`;
    this.logger.log(`[access-payment] calling processPropertyPayment via gRPC brokerCode=${dto.brokerCode} amount=${dto.amount}`);

    try {
      const paymentResult = await firstValueFrom(
        this.paymentClient.getService('PaymentService').processPropertyPayment({
          customerPhone: dto.customerPhone || 'anonymous',
          customerEmail: dto.customerEmail || '',
          customerName: dto.customerName || 'Customer',
          customerId: dto.customerId,
          amount: dto.amount,
          reasonForPayment: 'booking',
          propertyId: dto.propertyId || '',
          brokerCode: dto.brokerCode,
        }).pipe(
          timeout(120000),
        ),
      );
      this.logger.log(`[access-payment] processPropertyPayment result success=${paymentResult.success} transactionCode=${paymentResult.transactionCode}`);

      const isSuccess = paymentResult.success;
      this.logger.log(`[access-payment] payment outcome isSuccess=${isSuccess}`);

      this.logger.log(`[access-payment] saving access record paymentStatus=${isSuccess ? 'SUCCESS' : 'PENDING'}`);
      const access = this.accessRepo.create({
        customerId: dto.customerId,
        brokerCode: dto.brokerCode,
        propertyId: dto.propertyId,
        paymentStatus: isSuccess ? 'SUCCESS' : 'PENDING',
        amount: dto.amount,
        transactionCode: paymentResult.transactionCode || referenceNumber,
        transactionId: paymentResult.transactionId || paymentResult.referenceNumber,
        customerEmail: dto.customerEmail,
        customerPhone: dto.customerPhone,
        customerName: dto.customerName,
        careerExamples: dto.careerExamples,
      });

      await this.accessRepo.save(access);
      this.logger.log(`[access-payment] access record saved successfully`);

      if (isSuccess) {
        this.logger.log(`[access-payment] publishing invoice notification event`);
        this.redis.publish('send_property_payment_invoice', JSON.stringify({
          customerPhone: dto.customerPhone,
          customerEmail: dto.customerEmail,
          customerName: dto.customerName,
          amount: dto.amount,
          recipientPhone: dto.customerPhone,
          recipientName: dto.customerName || 'Customer',
          transactionCode: paymentResult.transactionCode || referenceNumber,
          date: new Date().toISOString(),
          brokerCode: dto.brokerCode,
          referenceNumber: paymentResult.referenceNumber,
          transactionId: paymentResult.transactionId,
        }));
      }

      this.logger.log(`[access-payment] returning success=${isSuccess}`);
      return {
        success: isSuccess,
        message: isSuccess ? 'Payment processed successfully' : 'Payment is being processed',
        referenceNumber: paymentResult.referenceNumber || referenceNumber,
        transactionId: paymentResult.transactionId,
      };
    } catch (error) {
      this.logger.error(`[access-payment] FAILED error=${(error as Error).message} stack=${(error as Error).stack}`);
      this.logger.log(`[access-payment] saving failed access record`);
      const failedAccess = this.accessRepo.create({
        customerId: dto.customerId,
        brokerCode: dto.brokerCode,
        propertyId: dto.propertyId,
        paymentStatus: 'FAILED',
        amount: dto.amount,
        transactionCode: referenceNumber,
        transactionId: referenceNumber,
        customerEmail: dto.customerEmail,
        customerPhone: dto.customerPhone,
        customerName: dto.customerName,
        careerExamples: dto.careerExamples,
      });

      await this.accessRepo.save(failedAccess);
      this.logger.log(`[access-payment] failed access record saved`);

      return {
        success: false,
        message: `Payment processing failed: ${(error as Error).message}`,
        referenceNumber,
        transactionId: referenceNumber,
      };
    }
  }

  async getBrokerPropertiesForCustomer(dto: { customerId: string; brokerCode: string; page: number; limit: number }): Promise<{ properties: Array<{ id: string; title: string; description: string; propertyType: string; location: string; brokersUniqueCode: string; isAvailable: boolean; createdAt: Date; photoCount: number; videoCount: number; postgisSpatialField: string | null; imageUrl: string[]; videoUrl: string[]; price: number; brokerBookingFee: number; amount: number; bookingState: any }>; total: number }> {
    try {
      const page = Number(dto.page) || 1;
      const limit = Number(dto.limit) || 10;

      const [properties, total] = await this.propertyRepo.findAndCount({
        where: { brokersUniqueCode: dto.brokerCode, showOnLandingPage: true },
        skip: (page - 1) * limit,
        take: limit,
        order: { createdAt: 'DESC' },
      });

      return {
        properties: properties.map(p => ({
          ...this.serializeProperty(p, p.postgis_spatial_field),
          amount: 0,
          bookingState: this.computeBookingState(p),
        })),
        total,
      };
    } catch (err) {
      this.logger.error(`Failed to get broker properties for customer ${dto.customerId}:`, err);
      throw err;
    }
  }

async createCustomerBooking(dto: { customerId: string; propertyId: string; customerName: string; customerPhone: string; customerEmail?: string; date: string; amount: number; reason?: string; status?: string; deviceId?: string | null }): Promise<{ success: boolean; message: string; bookingId?: string; bookingCode?: string; brokerPhone?:string }> {
    this.logger.log(`[Property] createCustomerBooking START customerId=${dto.customerId} propertyId=${dto.propertyId} amount=${dto.amount}`);
    try {
      // No session validation needed - customerId comes from JWT

      const property = await this.propertyRepo.findOne({ where: { id: dto.propertyId } });
      if (!property) {
        throw new BadRequestException('Property not found');
      }

      // Only an active claim blocks a new booking. Viewers kept for history after a
      // 'released' / 'declined' booking must not prevent re-listing.
      const hasActiveBooking = (property.allowedViewers ?? []).some((v: any) => v && v.status === 'booked');
      if (!property.isAvailable || hasActiveBooking) {
        throw new BadRequestException('Property is already booked');
      }

      const broker = await firstValueFrom(
        this.brokerClient.getService('BrokerService').GetBrokerByCode({ brokerCode: property.brokersUniqueCode }).pipe(
          timeout(5000),
        ),
      );
      const brokerData = (broker as any)?.broker || broker || {};
      const brokerPhone = brokerData.phoneNumber || '';
      const subscriptionTier = brokerData.subscriptionTier || 'prop';
      const subscriptionExpiresAt = brokerData.subscriptionExpiresAt ? new Date(brokerData.subscriptionExpiresAt) : null;
      if (subscriptionTier !== 'prop' && subscriptionExpiresAt && subscriptionExpiresAt < new Date()) {
        throw new BadRequestException(`This property is unavailable because the broker's ${subscriptionTier} subscription has expired.`);
      }

      const paymentResult: any = await firstValueFrom(
        this.paymentClient.getService('PaymentService').processPropertyPayment({
          customerPhone: dto.customerPhone,
          customerEmail: dto.customerEmail,
          customerName: dto.customerName,
          customerId: dto.customerId,
          amount: dto.amount,
          reasonForPayment: 'booking',
          propertyId: dto.propertyId,
          brokerCode: property.brokersUniqueCode,
        }).pipe(
          timeout(120000),
        ),
      );

      const transactionCode = paymentResult?.transactionCode;
      if (!transactionCode) {
        this.logger.error(`[Property] createCustomerBooking MISSING transactionCode from paymentResult=${JSON.stringify(paymentResult)}`);
        throw new BadRequestException('Payment did not return a transaction code');
      }
      this.logger.log(`[Property] createCustomerBooking paymentResult success=${paymentResult?.success} transactionCode=${transactionCode}`);

      const isSuccess = paymentResult?.success === true;
      const bookingCode = this.generateBookingCode();

      if (!isSuccess) {
        // Payment failed - don't book the property, return failure
        return {
          success: false,
          message: paymentResult?.message || 'payment failed',
          bookingId: transactionCode,
          bookingCode,
        };
      }

      // Payment succeeded - create the booking
      const escrowAmount = Number(paymentResult?.netAmount ?? dto.amount ?? 0);
      const escrowEndsAt = new Date(Date.now() + DEFAULT_ESCROW_DAYS * 24 * 60 * 60 * 1000).toISOString();
      const viewer: AllowedViewer = {
        customerId: dto.customerId,
        customerPhone: dto.customerPhone,
        customerName: dto.customerName,
        transactionCode,
        amount: dto.amount,
        transactionId: paymentResult?.transactionId || `booking-${Date.now()}`,
        date: dto.date,
        customerEmail: dto.customerEmail,
        reason: dto.reason,
        status: 'booked',
        bookingCode,
        // Booking funds sit in the broker's held (escrow) balance until the
        // customer releases them or the countdown expires.
        escrowEnabled: true,
        escrowDays: DEFAULT_ESCROW_DAYS,
        escrowEndsAt,
        escrowAmount,
        fundsReleased: false,
        fundsReversed: false,
      };

      property.allowedViewers = [...(property.allowedViewers ?? []), viewer];
      property.isAvailable = false;
      await this.propertyRepo.save(property);

      // Close the funnel: this session converted, so the drop-off alert jobs
      // must stop chasing this visitor for this demand.
      this.sessions
        ?.markConverted({
          deviceId: dto.deviceId || null,
          customerId: dto.customerId,
          propertyId: property.id,
        })
        .catch(() => undefined);

      this.redis.publish('broker_booking_created', JSON.stringify({
        brokerCode: property.brokersUniqueCode,
        propertyId: property.id,
        propertyTitle: property.title,
        customerName: dto.customerName,
        customerPhone: dto.customerPhone,
        amount: dto.amount,
        transactionCode,
        bookingCode,
        timestamp: new Date().toISOString(),
      }));

      this.redis.publish('customer_booking_confirmation', JSON.stringify({
        customerEmail: dto.customerEmail,
        customerPhone: dto.customerPhone,
        customerName: dto.customerName,
        propertyTitle: property.title,
        propertyId: property.id,
        location: property.location,
        amount: dto.amount,
        transactionCode,
        bookingCode,
        date: dto.date,
        status: 'booked',
        brokerPhone,
      }));

      if (!dto.customerId) {
        this.logger.warn(`[Property] createCustomerBooking skipping customer notification because customerId is missing for property=${dto.propertyId}`);
      } else {
        try {
          this.logger.log(`[Property] createCustomerBooking creating customer notification customerId=${dto.customerId} title=Booking confirmed`);
          await lastValueFrom(
            this.customerClient.getService('CustomerService').createNotification({
              customerId: dto.customerId,
              title: 'Booking confirmed',
              body: `Your booking for "${property.title}" has been confirmed. Transaction code: ${transactionCode}`,
              type: 'booking',
              dataJson: JSON.stringify({ propertyId: property.id, transactionCode, bookingCode, amount: dto.amount }),
            }).pipe(timeout(5000)),
          );
          this.logger.log(`[Property] createCustomerBooking customer notification CREATED for customerId=${dto.customerId}`);
        } catch (notifErr) {
          this.logger.warn(`[Property] createCustomerBooking FAILED to create customer notification for booking ${transactionCode}: ${(notifErr as Error).message}`);
        }
      }

      this.logger.log(`[Property] createCustomerBooking returning success=true bookingCode=${bookingCode} brokerPhone=${brokerPhone}`);

      return {
        success: true,
        message: paymentResult?.message || 'Booking created',
        bookingId: transactionCode,
        bookingCode,
        brokerPhone,
      };
    } catch (err) {
      this.logger.error(`Failed to create booking for property ${dto.propertyId}:`, err);
      throw err;
    }
  }

  async getPropertyDetailsForCustomer(dto: { customerId: string; propertyId: string; deviceId?: string | null; source?: string | null }): Promise<any> {
    try {
      // No session validation needed - customerId comes from JWT

      const property = await this.propertyRepo.findOne({ where: { id: dto.propertyId } });
      if (!property) {
        throw new BadRequestException('Property not found');
      }

      /*
      const access = await this.accessRepo.findOne({
        where: { sessionToken: dto.sessionToken, brokerCode: property.brokersUniqueCode, paymentStatus: 'SUCCESS' },
      });

      if (!access) {
        throw new BadRequestException('Payment required to view property details');
      }*/

      const broker = await firstValueFrom(
        this.brokerClient.getService('BrokerService').GetBrokerByCode({ brokerCode: property.brokersUniqueCode }).pipe(
          timeout(5000),
        ),
      );

      void this.recordViewSafely({
        propertyId: dto.propertyId,
        deviceId: dto.deviceId,
        customerId: dto.customerId,
        source: dto.source || 'customer_details',
      });

      return {
        id: property.id,
        title: property.title,
        description: property.description,
        propertyType: property.propertyType,
        listingKind: this.normalizeListingKind(property.listingKind),
        bedrooms: property.bedrooms ?? null,
        bathrooms: property.bathrooms ?? null,
        measurement: property.measurement ?? null,
        areaSqm: property.areaSqm ?? null,
        hasVideoTour: this.hasVideoTour(property),
        location: property.location,
        brokersUniqueCode: property.brokersUniqueCode,
        isAvailable: property.isAvailable,
        createdAt: property.createdAt,
        updatedAt: property.updatedAt,
        photoCount: property.photoCount,
        videoCount: property.videoCount,
        postgisSpatialField: property.postgis_spatial_field ? JSON.stringify(property.postgis_spatial_field) : null,
        imageUrl: property.imageUrl,
        videoUrl: property.videoUrl,
        price: property.price,
        brokerBookingFee: property.brokerBookingFee,
        brokerBrandName: broker?.brokerBrandName || property.brokerBrandName || '',
        bookingState: this.computeBookingState(property),
        amount: property.allowedViewers?.[0]?.amount || 0,
        brokerPhone: broker?.phoneNumber || '',
        brokerName: broker?.username || '',
        canBook: true,
      };
    } catch (err) {
      this.logger.error(`Failed to get property details for ${dto.propertyId}:`, err);
      throw err;
    }
  }

  async getPublicPropertyDetails(dto: { propertyId: string; brokerCode?: string; deviceId?: string | null; customerId?: string | null; source?: string | null }): Promise<any> {
    try {
      const property = await this.propertyRepo.findOne({ where: { id: dto.propertyId } });
      if (!property) {
        throw new BadRequestException('Property not found');
      }

      const broker = await firstValueFrom(
        this.brokerClient.getService('BrokerService').GetBrokerByCode({ brokerCode: property.brokersUniqueCode }).pipe(
          timeout(5000),
        ),
      );

      void this.recordViewSafely({
        propertyId: dto.propertyId,
        deviceId: dto.deviceId,
        customerId: dto.customerId,
        source: dto.source || 'customer_details',
      });

      return {
        id: property.id,
        title: property.title,
        description: property.description,
        propertyType: property.propertyType,
        listingKind: this.normalizeListingKind(property.listingKind),
        bedrooms: property.bedrooms ?? null,
        bathrooms: property.bathrooms ?? null,
        measurement: property.measurement ?? null,
        areaSqm: property.areaSqm ?? null,
        hasVideoTour: this.hasVideoTour(property),
        location: property.location,
        brokersUniqueCode: property.brokersUniqueCode,
        isAvailable: property.isAvailable,
        createdAt: property.createdAt,
        updatedAt: property.updatedAt,
        photoCount: property.photoCount,
        videoCount: property.videoCount,
        postgisSpatialField: property.postgis_spatial_field ? JSON.stringify(property.postgis_spatial_field) : null,
        imageUrl: property.imageUrl,
        videoUrl: property.videoUrl,
        price: property.price,
        brokerBookingFee: property.brokerBookingFee,
        brokerBrandName: broker?.brokerBrandName || property.brokerBrandName || '',
        bookingState: this.computeBookingState(property),
        amount: property.allowedViewers?.[0]?.amount || 0,
        brokerPhone: broker?.phoneNumber || '',
        brokerName: broker?.username || '',
        canBook: true,
      };
    } catch (err) {
      this.logger.error(`Failed to get public property details for ${dto.propertyId}:`, err);
      throw err;
    }
  }

  async getSimilarProperties(dto: { customerId: string; deviceId?: string | null; propertyId: string; limit?: number; minScore?: number; hasMinScore?: boolean }): Promise<{ properties: Array<{ id: string; title: string; description: string; propertyType: string; location: string; brokersUniqueCode: string; isAvailable: boolean; createdAt: Date; photoCount: number; videoCount: number; postgisSpatialField: string | null; imageUrl: string[]; videoUrl: string[]; price: number; brokerBookingFee: number; distanceKm: number | null; bookingState: any; totalBrokerProperties: number }>; total: number }> {
    try {
      const property = await this.propertyRepo.findOne({ where: { id: dto.propertyId } });
      if (!property) {
        throw new BadRequestException('Property not found');
      }

      const limit = Number(dto.limit) || 10;
      const geo = property.postgis_spatial_field;
      const identity = this.identityFromDto(dto);
      if (this.matching && (identity.deviceId || identity.customerId)) {
        try {
          const base = toListing(property);
          const pref = this.matching.preferenceFromListing(base, identity.deviceId, identity.customerId);
          const result = await this.matching.recommendEntities(pref, {
            deviceId: identity.deviceId,
            customerId: identity.customerId,
            personalize: true,
            limit,
            offset: 0,
            // Use the explicit hasMinScore presence flag instead of `> 0`, so a
            // caller can deliberately request an unthrottled floor (minScore 0).
            // Only when the flag is absent do we defer to the admin setting.
            minScore: dto.hasMinScore ? Number(dto.minScore) : undefined,
          });
          const properties = await this.enrichPropertyRows(result.results.map((r) => r.entity), { distanceFrom: geo });
          if (properties.length > 0 || result.results.length > 0) {
            return { properties, total: result.page.passedThreshold || properties.length };
          }
        } catch (err) {
          this.logger.warn(`Similar property matching failed, falling back to legacy query: ${(err as Error).message}`);
        }
      }

      const priceRange = property.price * 0.3;

      let query = this.propertyRepo.createQueryBuilder('property')
        .where('property.isAvailable = :isAvailable', { isAvailable: true })
        .andWhere('property.showOnLandingPage = :showOnLandingPage', { showOnLandingPage: true })
        .andWhere('property.id != :id', { id: dto.propertyId })
        .andWhere('property.propertyType ILIKE :propertyType', { propertyType: property.propertyType });

      if (property.subCounty) {
        query = query.andWhere('property.subCounty = :subCounty', { subCounty: property.subCounty });
      }

      if (property.district) {
        query = query.andWhere('property.district = :district', { district: property.district });
      }

      if (property.price > 0) {
        query = query.andWhere('property.price BETWEEN :minPrice AND :maxPrice', {
          minPrice: property.price - priceRange,
          maxPrice: property.price + priceRange,
        });
      }

      if (geo) {
        const earthRadius = 6371;
        query = query.andWhere(
          `(${earthRadius} * acos(cos(radians(:lat)) * cos(radians((property.postgis_spatial_field->>'lat')::numeric)) * cos(radians((property.postgis_spatial_field->>'lng')::numeric) - radians(:lng)) + sin(radians(:lat)) * sin(radians((property.postgis_spatial_field->>'lat')::numeric)))) <= :radius`,
          { lat: geo.lat, lng: geo.lng, radius: 50 }
        );
      }

      query = query.orderBy('property.createdAt', 'DESC').take(limit);

      const properties = await query.getMany();

      const brokerCodes = [...new Set(properties.map(p => p.brokersUniqueCode))];
      const brokerPropertyCounts: Record<string, number> = {};
      if (brokerCodes.length > 0) {
        const counts = await this.propertyRepo.createQueryBuilder('property')
          .select('property.brokersUniqueCode', 'brokerCode')
          .addSelect('COUNT(*)', 'count')
          .where('property.brokersUniqueCode IN (:...codes)', { codes: brokerCodes })
          .groupBy('property.brokersUniqueCode')
          .getRawMany();
        for (const row of counts) {
          brokerPropertyCounts[row.brokerCode] = Number(row.count);
        }
      }

      return {
        properties: properties.map(p => {
          const pGeo = p.postgis_spatial_field;
          const distance = pGeo && geo ? this.haversineDistance(geo.lat, geo.lng, pGeo.lat, pGeo.lng) : null;
          return {
            ...this.serializeProperty(p, pGeo),
            distanceKm: distance ? Math.round(distance * 100) / 100 : null,
            totalBrokerProperties: brokerPropertyCounts[p.brokersUniqueCode] || 0,
          };
        }),
        total: properties.length,
      };
    } catch (err) {
      this.logger.error(`Failed to get similar properties for ${dto.propertyId}:`, err);
      throw err;
    }
  }

  async getCustomerBookings(dto: { customerId: string; customerEmail?: string; page: number; limit: number }): Promise<{ bookings: CustomerBookingView[]; total: number }> {
    try {
      const page = Number(dto.page) || 1;
    const limit = Number(dto.limit) || 10;

    // Reverse any booking escrows whose countdown already expired so the
    // list below always reflects the current state of held funds.
    await this.sweepExpiredEscrows();

    // Bookings live inside each property's allowedViewers JSON, so they cannot be
    // filtered or paged in SQL. Previously this paged over *properties* and then
    // filtered viewers in memory, which silently dropped any booking whose
    // property fell outside the requested window. Scan all properties, collect
    // the caller's bookings, then page the resulting list.
    const properties = await this.propertyRepo.find({ where: {} });

    const allBookings: CustomerBookingView[] = [];

    for (const property of properties) {
      const viewers = property.allowedViewers || [];
      for (const viewer of viewers) {
        if (!viewer || !viewer.customerPhone) continue;

        // Bookings created before the gateway could resolve a customerId were
        // stored with an empty owner, so fall back to the customer email to
        // recover them rather than leaving them permanently invisible.
        const matchesCustomerId = !!dto.customerId && viewer.customerId === dto.customerId;
        const matchesLegacyEmail =
          !viewer.customerId &&
          !!dto.customerEmail &&
          !!viewer.customerEmail &&
          viewer.customerEmail.toLowerCase() === dto.customerEmail.toLowerCase();

        if (matchesCustomerId || matchesLegacyEmail) {
          allBookings.push({
            id: viewer.transactionId || `${property.id}-${viewer.customerPhone}`,
            propertyId: property.id,
            propertyTitle: property.title,
            imageUrl: property.imageUrl?.[0] || '',
            price: property.price ?? 0,
            listingKind: property.listingKind || 'rent',
            customerName: viewer.customerName || 'Unknown',
            customerPhone: viewer.customerPhone,
            customerEmail: viewer.customerEmail,
            date: viewer.date || property.createdAt.toISOString(),
            amount: viewer.amount || 0,
            transactionCode: viewer.transactionCode || '',
            reason: viewer.reason,
            status: viewer.status || 'booked',
            location: property.location,
            bookingCode: viewer.bookingCode || '',
            escrowEnabled: !!viewer.escrowEnabled,
            escrowDays: viewer.escrowDays || 0,
            escrowMinutes: viewer.escrowMinutes || 0,
            escrowEndsAt: viewer.escrowEndsAt || '',
            escrowAmount: viewer.escrowAmount || 0,
            fundsReleased: !!viewer.fundsReleased,
            fundsReversed: !!viewer.fundsReversed,
          });
        }
      }
    }

    // Newest first so a freshly created booking is always on page 1.
    allBookings.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());

    const total = allBookings.length;
    const bookings = allBookings.slice((page - 1) * limit, page * limit);

    this.logger.log(`[Property] getCustomerBookings customerId=${dto.customerId} matched=${total} page=${page} limit=${limit} returned=${bookings.length}`);

    return { bookings, total };
    } catch (err) {
      this.logger.error(`Failed to get customer bookings for customer ${dto.customerId}:`, err);
      throw err;
    }
  }

  async getBookingByCode(dto: { transactionCode: string }): Promise<{ booking: CustomerBookingView | null }> {
    try {
      const [properties] = await this.propertyRepo.findAndCount({
        where: {},
        take: 1000,
      });

      for (const property of properties) {
        const viewers = property.allowedViewers || [];
        const viewer = viewers.find(v => v.transactionCode === dto.transactionCode);
        if (viewer) {
          return {
            booking: {
              id: viewer.transactionId || `${property.id}-${viewer.customerPhone}`,
              propertyId: property.id,
              propertyTitle: property.title,
              imageUrl: property.imageUrl?.[0] || '',
              price: property.price ?? 0,
              listingKind: property.listingKind || 'rent',
              customerName: viewer.customerName || 'Unknown',
              customerPhone: viewer.customerPhone,
              customerEmail: viewer.customerEmail,
              date: viewer.date || property.createdAt.toISOString(),
              amount: viewer.amount || 0,
              transactionCode: viewer.transactionCode || '',
              reason: viewer.reason,
              status: viewer.status || 'booked',
              location: property.location,
              bookingCode: viewer.bookingCode || '',
              escrowEnabled: !!viewer.escrowEnabled,
              escrowDays: viewer.escrowDays || 0,
            escrowMinutes: viewer.escrowMinutes || 0,
              escrowEndsAt: viewer.escrowEndsAt || '',
              escrowAmount: viewer.escrowAmount || 0,
              fundsReleased: !!viewer.fundsReleased,
              fundsReversed: !!viewer.fundsReversed,
            },
          };
        }
      }

      return { booking: null };
    } catch (err) {
      this.logger.error(`Failed to get booking by code ${dto.transactionCode}:`, err);
      throw err;
    }
  }

  async getBookingByBookingCode(dto: { bookingCode: string; customerPhone?: string }): Promise<{ booking: CustomerBookingView | null }> {
    try {
      const [properties] = await this.propertyRepo.findAndCount({
        where: {},
        take: 1000,
      });

      for (const property of properties) {
        const viewers = property.allowedViewers || [];
        const viewer = viewers.find(v => v.bookingCode === dto.bookingCode && (!dto.customerPhone || v.customerPhone === dto.customerPhone));
        if (viewer) {
          return {
            booking: {
              id: viewer.transactionId || `${property.id}-${viewer.customerPhone}`,
              propertyId: property.id,
              propertyTitle: property.title,
              imageUrl: property.imageUrl?.[0] || '',
              price: property.price ?? 0,
              listingKind: property.listingKind || 'rent',
              customerName: viewer.customerName || 'Unknown',
              customerPhone: viewer.customerPhone,
              customerEmail: viewer.customerEmail,
              date: viewer.date || property.createdAt.toISOString(),
              amount: viewer.amount || 0,
              transactionCode: viewer.transactionCode || '',
              bookingCode: viewer.bookingCode || '',
              reason: viewer.reason,
              status: viewer.status || 'booked',
              location: property.location,
              escrowEnabled: !!viewer.escrowEnabled,
              escrowDays: viewer.escrowDays || 0,
            escrowMinutes: viewer.escrowMinutes || 0,
              escrowEndsAt: viewer.escrowEndsAt || '',
              escrowAmount: viewer.escrowAmount || 0,
              fundsReleased: !!viewer.fundsReleased,
              fundsReversed: !!viewer.fundsReversed,
            },
          };
        }
      }

      return { booking: null };
    } catch (err) {
      this.logger.error(`Failed to get booking by booking code ${dto.bookingCode}:`, err);
      throw err;
    }
  }

  async getBookingsByPhone(dto: { customerPhone: string; page: number; limit: number }): Promise<{ bookings: CustomerBookingView[]; total: number }> {
    try {
      const page = Number(dto.page) || 1;
      const limit = Number(dto.limit) || 10;

      // Reverse any booking escrows whose countdown already expired so the
      // list below always reflects the current state of held funds.
      await this.sweepExpiredEscrows();

      const [properties] = await this.propertyRepo.findAndCount({
        where: {},
        skip: (page - 1) * limit,
        take: limit,
      });

      const bookings: CustomerBookingView[] = [];

      for (const property of properties) {
        const viewers = property.allowedViewers || [];
        for (const viewer of viewers) {
          if (viewer && viewer.customerPhone === dto.customerPhone) {
            bookings.push({
              id: viewer.transactionId || `${property.id}-${viewer.customerPhone}`,
              propertyId: property.id,
              propertyTitle: property.title,
              imageUrl: property.imageUrl?.[0] || '',
              price: property.price ?? 0,
              listingKind: property.listingKind || 'rent',
              customerName: viewer.customerName || 'Unknown',
              customerPhone: viewer.customerPhone,
              customerEmail: viewer.customerEmail,
              date: viewer.date || property.createdAt.toISOString(),
              amount: viewer.amount || 0,
              transactionCode: viewer.transactionCode || '',
              reason: viewer.reason,
              status: viewer.status || 'booked',
              location: property.location,
              bookingCode: viewer.bookingCode || '',
              escrowEnabled: !!viewer.escrowEnabled,
              escrowDays: viewer.escrowDays || 0,
            escrowMinutes: viewer.escrowMinutes || 0,
              escrowEndsAt: viewer.escrowEndsAt || '',
              escrowAmount: viewer.escrowAmount || 0,
              fundsReleased: !!viewer.fundsReleased,
              fundsReversed: !!viewer.fundsReversed,
            });
          }
        }
      }

      return { bookings, total: bookings.length };
    } catch (err) {
      this.logger.error(`Failed to get bookings by phone ${dto.customerPhone}:`, err);
      throw err;
    }
  }

  async SearchPropertiesByBrokerTitle(dto: { query: string; customerId?: string; page: number; limit: number; lat?: number; lng?: number; radiusKm?: number }): Promise<{ properties: Array<{ id: string; title: string; description: string; propertyType: string; location: string; brokersUniqueCode: string; isAvailable: boolean; createdAt: Date; photoCount: number; videoCount: number; postgisSpatialField: string | null; imageUrl: string[]; videoUrl: string[]; distanceKm: number | null; bookingState: any; totalBrokerProperties: number }>; total: number }> {
    try {
      const page = Number(dto.page) || 1;
      const limit = Number(dto.limit) || 10;

      // Resolve brokers whose name/title/email/brandName match the query,
      // so properties can also be matched by their broker's brand name.
      const brokers = await lastValueFrom(
        this.brokerClient.getService('BrokerService').SearchBrokers({ query: dto.query }),
      ).catch(() => ({ brokers: [] }));
      const brokerCodes = (brokers.brokers || []).map((b: any) => b.brokerCode).filter(Boolean);

      let query = this.propertyRepo.createQueryBuilder('property')
        .where('property.isAvailable = :isAvailable', { isAvailable: true })
        .andWhere('property.showOnLandingPage = :showOnLandingPage', { showOnLandingPage: true });

      if (dto.query) {
        query = query.andWhere(
          '(property.title ILIKE :title OR property.brokersUniqueCode IN (:...codes))',
          {
            title: `%${dto.query}%`,
            codes: brokerCodes.length ? brokerCodes : ['__none__'],
          },
        );
      }

      if (dto.lat != null && dto.lng != null) {
        const radiusKm = dto.radiusKm || 10;
        const earthRadius = 6371;
        query = query.andWhere(
          `(${earthRadius} * acos(cos(radians(:lat)) * cos(radians((property.postgis_spatial_field->>'lat')::numeric)) * cos(radians((property.postgis_spatial_field->>'lng')::numeric) - radians(:lng)) + sin(radians(:lat)) * sin(radians((property.postgis_spatial_field->>'lat')::numeric)))) <= :radius`,
          { lat: dto.lat, lng: dto.lng, radius: radiusKm }
        );
      }

      query = query.orderBy('property.createdAt', 'DESC');
      query = query.skip((page - 1) * limit).take(limit);

      const [properties, total] = await query.getManyAndCount();

      const resultBrokerCodes = [...new Set(properties.map(p => p.brokersUniqueCode))];
      const brokerPropertyCounts: Record<string, number> = {};
      if (resultBrokerCodes.length > 0) {
        const counts = await this.propertyRepo.createQueryBuilder('property')
          .select('property.brokersUniqueCode', 'brokerCode')
          .addSelect('COUNT(*)', 'count')
          .where('property.brokersUniqueCode IN (:...codes)', { codes: resultBrokerCodes })
          .groupBy('property.brokersUniqueCode')
          .getRawMany();
        for (const row of counts) {
          brokerPropertyCounts[row.brokerCode] = Number(row.count);
        }
      }

      const hasFilter = [
        dto.brokerCode, dto.brokerBrandName, dto.subCounty, dto.district,
        dto.minPrice, dto.maxPrice, dto.fromDate, dto.toDate,
        dto.lat, dto.lng, dto.radiusKm, dto.propertyType, dto.location,
      ].some(v => v !== undefined && v !== '');

      if (hasFilter) {
        await this.recordSearch({
          customerId: dto.customerId,
          deviceId: dto.deviceId,
          query: dto.propertyType || '',
          location: dto.location || '',
          radius: dto.radiusKm,
          propertyType: dto.propertyType || '',
          filters: {
            brokerCode: dto.brokerCode,
            brokerBrandName: dto.brokerBrandName,
            subCounty: dto.subCounty,
            district: dto.district,
            minPrice: dto.minPrice,
            maxPrice: dto.maxPrice,
            fromDate: dto.fromDate,
            toDate: dto.toDate,
            lat: dto.lat,
            lng: dto.lng,
            radiusKm: dto.radiusKm,
          },
          resultPropertyIds: properties.map(p => p.id),
          resultCount: total,
          minPrice: dto.minPrice,
          maxPrice: dto.maxPrice,
          subCounty: dto.subCounty,
          district: dto.district,
        });
      }

      return {
        properties: properties.map(p => {
          const geo = p.postgis_spatial_field;
          const distance = geo && dto.lat != null && dto.lng != null
            ? this.haversineDistance(dto.lat, dto.lng, geo.lat, geo.lng)
            : null;
          return {
            ...this.serializeProperty(p, geo),
            distanceKm: distance ? Math.round(distance * 100) / 100 : null,
            totalBrokerProperties: brokerPropertyCounts[p.brokersUniqueCode] || 0,
          };
        }),
        total,
      };
    } catch (err) {
      this.logger.error(`Failed to search properties by broker title for query ${dto.query}:`, err);
      throw err;
    }
  }

  private async validateCustomerSession(sessionToken: string): Promise<{ valid: boolean; sessionId: string; deviceId: string }> {
    try {
      this.logger.log(`[validateCustomerSession] START sessionToken=${sessionToken.substring(0, 8)}...`);
      const result = await firstValueFrom(
        this.authClient.getService('AuthService').ValidateCustomerSession({ sessionToken }).pipe(
          timeout(5000),
        ),
      );
      this.logger.log(`[validateCustomerSession] SUCCESS result=${JSON.stringify(result)}`);
      return { valid: !!result?.valid, sessionId: result?.sessionId || '', deviceId: result?.deviceId || '' };
    } catch (err) {
      this.logger.error(`[validateCustomerSession] FAILED error=${err}`);
      return { valid: false, sessionId: '', deviceId: '' };
    }
  }

  async GetPropertyClients(dto: { propertyId: string }): Promise<{ clients: Array<{ id: string; customerName: string; customerPhone: string; customerEmail?: string; date: string; amount: number; transactionCode: string; status?: string; reason?: string }>; total: number }> {
    try {
      const property = await this.propertyRepo.findOne({ where: { id: dto.propertyId } });
      if (!property) {
        return { clients: [], total: 0 };
      }
      const viewers = property.allowedViewers || [];
      return {
        clients: viewers.map((v, idx) => ({
          id: `${property.id}-${idx}`,
          customerName: v.customerName,
          customerPhone: v.customerPhone,
          customerEmail: v.customerEmail,
          date: v.date,
          amount: v.amount,
          transactionCode: v.transactionCode,
          status: v.status,
          reason: v.reason,
        })),
        total: viewers.length,
      };
    } catch (err) {
      this.logger.error(`Failed to get property clients for ${dto.propertyId}:`, err);
      throw err;
    }
  }

  async getFeaturedProperties(input: number | { limit?: number; deviceId?: string; customerId?: string; listingKind?: string; hasVideoTour?: boolean; personalize?: boolean }): Promise<{ properties: any[]; total: number }> {
    try {
      const dto = typeof input === 'number' ? { limit: input } : input;
      const limit = Number(dto.limit) || 6;
      const ranked = await this.recommendedEntitiesForDto(dto, { limit });
      if (ranked) {
        const properties = await this.enrichPropertyRows(ranked.results.map((r) => r.entity));
        return { properties, total: ranked.total || properties.length };
      }

      const properties = await this.propertyRepo.find({
        where: { showOnLandingPage: true },
        order: { createdAt: 'DESC' },
        take: limit,
      });

      return {
        properties: properties.map(p => ({
          id: p.id,
          title: p.title,
          description: p.description,
          propertyType: p.propertyType,
          location: p.location,
          brokersUniqueCode: p.brokersUniqueCode,
          isAvailable: p.isAvailable,
          showOnLandingPage: p.showOnLandingPage ?? true,
          createdAt: p.createdAt,
          updatedAt: p.updatedAt,
          photoCount: p.photoCount,
          videoCount: p.videoCount,
          postgisSpatialField: p.postgis_spatial_field ? JSON.stringify(p.postgis_spatial_field) : null,
          imageUrl: p.imageUrl,
          videoUrl: p.videoUrl,
          price: p.price,
          brokerBookingFee: p.brokerBookingFee,
          bookingState: this.computeBookingState(p),
        })),
        total: properties.length,
      };
    } catch (err) {
      this.logger.error('Failed to get featured properties:', err);
      throw err;
    }
  }

  async recordSearch(dto: { customerId: string; deviceId?: string | null; query?: string; location?: string; radius?: number; propertyType?: string; listingKind?: string; hasVideoTour?: boolean; filters?: any; filtersJson?: string; resultPropertyIds?: string[]; resultPropertyIdsJson?: string; resultCount?: number; minPrice?: number; maxPrice?: number; subCounty?: string; district?: string }): Promise<{ success: boolean }> {
    try {
      let filters = dto.filters;
      if ((filters === undefined || filters === null) && dto.filtersJson) {
        try {
          filters = JSON.parse(dto.filtersJson);
        } catch {
          filters = {};
        }
      }
      let resultPropertyIds = dto.resultPropertyIds;
      if ((!resultPropertyIds || resultPropertyIds.length === 0) && dto.resultPropertyIdsJson) {
        try {
          const parsed = JSON.parse(dto.resultPropertyIdsJson);
          resultPropertyIds = Array.isArray(parsed) ? parsed.map(String) : undefined;
        } catch {
          resultPropertyIds = undefined;
        }
      }
      const filtersPayload = filters && typeof filters === 'object' ? filters : {};
      const now = new Date();
      const oneMinuteAgo = new Date(now.getTime() - 60 * 1000);
      const identityWhere = dto.deviceId
        ? { deviceId: dto.deviceId }
        : { customerId: dto.customerId || '' };

      const recentSearch = await this.searchRepo.findOne({
        where: {
          ...identityWhere,
          createdAt: Between(oneMinuteAgo, now),
        },
        order: { createdAt: 'DESC' },
      });

      if (recentSearch) {
        const currentFilters = filtersPayload;
        let recentFilters: Record<string, any> = {};
        try {
          recentFilters = recentSearch.filtersJson ? JSON.parse(recentSearch.filtersJson) : {};
        } catch {
          recentFilters = {};
        }

        const filterKeys = Object.keys(currentFilters);
        const matchCount = filterKeys.filter(k =>
          recentFilters[k] !== undefined &&
          recentFilters[k] === currentFilters[k]
        ).length;

        if (filterKeys.length > 0 && matchCount / filterKeys.length > 0.5) {
          recentSearch.query = dto.query || '';
          recentSearch.location = dto.location || '';
          recentSearch.radius = Number(dto.radius) || 0;
          recentSearch.propertyType = dto.propertyType || '';
          recentSearch.filtersJson = filtersPayload ? JSON.stringify(filtersPayload) : '';
          recentSearch.resultPropertyIdsJson = resultPropertyIds ? JSON.stringify(resultPropertyIds) : '';
          recentSearch.resultCount = Number(dto.resultCount) || 0;
          recentSearch.minPrice = Number(dto.minPrice) || 0;
          recentSearch.maxPrice = Number(dto.maxPrice) || 0;
          recentSearch.subCounty = dto.subCounty || '';
          recentSearch.district = dto.district || '';
          recentSearch.deviceId = dto.deviceId || recentSearch.deviceId || null;
          recentSearch.listingKind = dto.listingKind || recentSearch.listingKind || 'rent';
          recentSearch.hasVideoTour = Boolean(dto.hasVideoTour ?? recentSearch.hasVideoTour);
          await this.searchRepo.save(recentSearch);
          this.trackSearch(recentSearch);
          return { success: true };
        }
      }

      const search = this.searchRepo.create({
        customerId: dto.customerId || '',
        deviceId: dto.deviceId || null,
        query: dto.query || '',
        location: dto.location || '',
        radius: Number(dto.radius) || 0,
        propertyType: dto.propertyType || '',
        listingKind: dto.listingKind || 'rent',
        hasVideoTour: Boolean(dto.hasVideoTour),
        filtersJson: filtersPayload ? JSON.stringify(filtersPayload) : '',
        resultPropertyIdsJson: resultPropertyIds ? JSON.stringify(resultPropertyIds) : '',
        resultCount: Number(dto.resultCount) || 0,
        minPrice: Number(dto.minPrice) || 0,
        maxPrice: Number(dto.maxPrice) || 0,
        subCounty: dto.subCounty || '',
        district: dto.district || '',
      });

      await this.searchRepo.save(search);
      this.trackSearch(search);
      return { success: true };
    } catch (err) {
      this.logger.error(`Failed to record search: ${(err as Error).message}`);
      return { success: false };
    }
  }

  /**
   * Mirrors a recorded search onto the session funnel so the demand signal is
   * queryable per session. Best effort: a missing session service or a tracking
   * failure must never fail the search request itself.
   */
  private trackSearch(search: CustomerSearchEntity): void {
    if (!this.sessions) return;
    const intent = {
      query: search.query || '',
      propertyType: search.propertyType || '',
      listingKind: search.listingKind || 'rent',
      minPrice: Number(search.minPrice) || 0,
      maxPrice: Number(search.maxPrice) || 0,
      area: search.subCounty || search.location || '',
      subCounty: search.subCounty || '',
      district: search.district || '',
      radiusKm: Number(search.radius) || 0,
      resultCount: Number(search.resultCount) || 0,
    };
    this.sessions
      .record({
        deviceId: search.deviceId || null,
        customerId: search.customerId || null,
        city: search.district || '',
        area: intent.area,
        intent,
        event: { stage: 'search', searchId: Number(search.id) || null, metadata: intent },
      })
      .then((result) => {
        if (result?.sessionId && !search.sessionId) {
          this.searchRepo.update({ id: search.id }, { sessionId: result.sessionId }).catch(() => undefined);
        }
      })
      .catch(() => undefined);
  }

  async getCustomerSearches(dto: { customerId: string; page: number; limit: number }): Promise<{ searches: any[]; total: number }> {
    try {
      const page = Number(dto.page) || 1;
      const limit = Number(dto.limit) || 10;

      const [searches, total] = await this.searchRepo.findAndCount({
        where: { customerId: dto.customerId },
        order: { createdAt: 'DESC' },
        skip: (page - 1) * limit,
        take: limit,
      });

      return {
        searches: searches.map(s => ({
          id: s.id,
          customerId: s.customerId,
          query: s.query,
          location: s.location,
          radius: s.radius,
          propertyType: s.propertyType,
          deviceId: s.deviceId || '',
          listingKind: s.listingKind || 'rent',
          hasVideoTour: Boolean(s.hasVideoTour),
          // filters excluded from list response to avoid protobuf buffer overflow
          filters: null,
          resultCount: s.resultCount,
          resultPropertyIds: s.resultPropertyIdsJson ? JSON.parse(s.resultPropertyIdsJson) : [],
          createdAt: s.createdAt,
        })),
        total,
      };
    } catch (err) {
      this.logger.error(`Failed to get customer searches: ${(err as Error).message}`);
      throw err;
    }
  }

  async getCustomerSearchById(id: string): Promise<any> {
    try {
      const search = await this.searchRepo.findOne({ where: { id } });
      if (!search) {
        return null;
      }
      return {
        id: search.id,
        customerId: search.customerId,
        query: search.query,
        location: search.location,
        radius: search.radius,
        propertyType: search.propertyType,
        deviceId: search.deviceId || '',
        listingKind: search.listingKind || 'rent',
        hasVideoTour: Boolean(search.hasVideoTour),
        filters: search.filtersJson ? JSON.parse(search.filtersJson) : null,
        resultCount: search.resultCount,
        resultPropertyIds: search.resultPropertyIdsJson ? JSON.parse(search.resultPropertyIdsJson) : [],
        minPrice: search.minPrice,
        maxPrice: search.maxPrice,
        subCounty: search.subCounty,
        district: search.district,
        createdAt: search.createdAt,
      };
    } catch (err) {
      this.logger.error(`Failed to get search by id ${id}: ${(err as Error).message}`);
      throw err;
    }
  }

  async getAllCustomerSearches(dto: {
    page: number; limit: number; customerId?: string; deviceId?: string; query?: string;
    propertyType?: string; location?: string; brokerCode?: string; brokerBrandName?: string;
    listingKind?: string; hasVideoTour?: boolean;
    subCounty?: string; district?: string; minPrice?: number; maxPrice?: number;
    fromDate?: string; toDate?: string; lat?: number; lng?: number; radiusKm?: number;
  }): Promise<{ searches: any[]; total: number }> {
    try {
      const page = Number(dto.page) || 1;
      const limit = Number(dto.limit) || 20;
      const where: any = {};

      if (dto.customerId) {
        where.customerId = dto.customerId;
      }
      if (dto.deviceId) {
        where.deviceId = dto.deviceId;
      }
      if (dto.listingKind) {
        where.listingKind = ILike(`%${dto.listingKind}%`);
      }
      if (dto.hasVideoTour) {
        where.hasVideoTour = true;
      }
      if (dto.query) {
        where.query = ILike(`%${dto.query}%`);
      }
      if (dto.propertyType) {
        where.propertyType = ILike(dto.propertyType);
      }
      if (dto.location) {
        where.location = ILike(`%${dto.location}%`);
      }
      if (dto.subCounty) {
        where.subCounty = ILike(`%${dto.subCounty}%`);
      }
      if (dto.district) {
        where.district = ILike(`%${dto.district}%`);
      }
      if (dto.minPrice) {
        where.minPrice = Number(dto.minPrice);
      }
      if (dto.maxPrice) {
        where.maxPrice = Number(dto.maxPrice);
      }
      if (dto.fromDate) {
        if (dto.toDate) {
          where.createdAt = Between(new Date(dto.fromDate), new Date(dto.toDate));
        } else {
          where.createdAt = Between(new Date(dto.fromDate), new Date());
        }
      } else if (dto.toDate) {
        where.createdAt = LessThan(new Date(dto.toDate));
      }

      const [searches, total] = await this.searchRepo.findAndCount({
        where,
        order: { id: 'DESC' },
        skip: (page - 1) * limit,
        take: limit,
      });

      return {
        searches: searches.map(s => ({
          id: s.id,
          customerId: s.customerId,
          query: s.query,
          location: s.location,
          radius: s.radius,
          propertyType: s.propertyType,
          deviceId: s.deviceId || '',
          listingKind: s.listingKind || 'rent',
          hasVideoTour: Boolean(s.hasVideoTour),
          filters: s.filtersJson || '',
          resultCount: s.resultCount,
          resultPropertyIds: s.resultPropertyIdsJson ? JSON.parse(s.resultPropertyIdsJson) : [],
          minPrice: s.minPrice,
          maxPrice: s.maxPrice,
          subCounty: s.subCounty,
          district: s.district,
          createdAt: s.createdAt,
        })),
        total,
      };
    } catch (err) {
      this.logger.error(`Failed to get all customer searches: ${(err as Error).message}`);
      throw err;
    }
  }

  async deleteCustomerSearch(dto: { id: string }): Promise<{ success: boolean; deletedCount: number }> {
    try {
      if (!dto?.id) {
        throw new BadRequestException('Search id is required');
      }
      const result = await this.searchRepo.delete({ id: dto.id });
      const deletedCount = result.affected ?? 0;
      this.logger.log(`Deleted customer search id=${dto.id} deletedCount=${deletedCount}`);
      return { success: deletedCount > 0, deletedCount };
    } catch (err) {
      this.logger.error(`Failed to delete customer search ${dto?.id}: ${(err as Error).message}`);
      throw err;
    }
  }

  async deleteCustomerSearches(dto: { ids: string[] }): Promise<{ success: boolean; deletedCount: number }> {
    try {
      const ids = (dto?.ids ?? []).filter((id): id is string => typeof id === 'string' && id.trim() !== '');
      if (ids.length === 0) {
        return { success: true, deletedCount: 0 };
      }
      const result = await this.searchRepo.delete(ids);
      const deletedCount = result.affected ?? 0;
      this.logger.log(`Deleted ${deletedCount} customer search(es) from ${ids.length} requested id(s)`);
      return { success: true, deletedCount };
    } catch (err) {
      this.logger.error(`Failed to delete customer searches: ${(err as Error).message}`);
      throw err;
    }
  }

  async toggleFavorite(dto: { customerId: string; propertyId: string; propertyTitle: string; propertyLocation?: string; brokerCode?: string; imageUrl?: string; price?: number }): Promise<{ favorited: boolean }> {
    try {
      // No session validation needed - customerId comes from JWT

      const existing = await this.favoriteRepo.findOne({
        where: { customerId: dto.customerId, propertyId: dto.propertyId },
      });

      if (existing) {
        await this.favoriteRepo.remove(existing);
        return { favorited: false };
      }

      const favorite = this.favoriteRepo.create({
        customerId: dto.customerId,
        propertyId: dto.propertyId,
        propertyTitle: dto.propertyTitle,
        propertyLocation: dto.propertyLocation || '',
        brokerCode: dto.brokerCode || '',
        imageUrl: dto.imageUrl || '',
        price: Number(dto.price) || 0,
      });

      await this.favoriteRepo.save(favorite);
      return { favorited: true };
    } catch (err) {
      this.logger.error(`Failed to toggle favorite: ${(err as Error).message}`);
      throw err;
    }
  }

  async getCustomerFavorites(dto: { customerId: string; page: number; limit: number }): Promise<{ favorites: Array<{ id: string; propertyId: string; propertyTitle: string; propertyLocation: string; brokerCode: string; imageUrl: string; price: number; createdAt: Date }>; total: number }> {
    try {
      const page = Number(dto.page) || 1;
      const limit = Number(dto.limit) || 10;
      const customerId = dto.customerId;

      if (!customerId) {
        throw new Error('Missing customerId for favorites lookup');
      }

      const [favorites, total] = await this.favoriteRepo.findAndCount({
        where: { customerId },
        order: { createdAt: 'DESC' },
        skip: (page - 1) * limit,
        take: limit,
      });

      return {
        favorites: favorites.map(f => ({
          id: f.id,
          propertyId: f.propertyId,
          propertyTitle: f.propertyTitle,
          propertyLocation: f.propertyLocation,
          brokerCode: f.brokerCode,
          imageUrl: f.imageUrl,
          price: f.price,
          createdAt: f.createdAt,
        })),
        total,
      };
    } catch (err) {
      this.logger.error(`Failed to get customer favorites: ${(err as Error).message}`);
      throw err;
    }
  }

  async getAllCustomerFavorites(dto: { page: number; limit: number }): Promise<{ favorites: Array<{ id: string; propertyId: string; propertyTitle: string; propertyLocation: string; brokerCode: string; imageUrl: string; price: number; createdAt: Date }>; total: number }> {
    try {
      const page = Number(dto.page) || 1;
      const limit = Number(dto.limit) || 20;

      const [favorites, total] = await this.favoriteRepo.findAndCount({
        order: { createdAt: 'DESC' },
        skip: (page - 1) * limit,
        take: limit,
      });

      return {
        favorites: favorites.map(f => ({
          id: f.id,
          propertyId: f.propertyId,
          propertyTitle: f.propertyTitle,
          propertyLocation: f.propertyLocation,
          brokerCode: f.brokerCode,
          imageUrl: f.imageUrl,
          price: f.price,
          createdAt: f.createdAt,
        })),
        total,
      };
    } catch (err) {
      this.logger.error(`Failed to get all customer favorites: ${(err as Error).message}`);
      throw err;
    }
  }

  async addComment(dto: { customerId: string; propertyId: string; customerName: string; customerPhone: string; customerEmail?: string; comment: string; rating?: number }): Promise<{ success: boolean; commentId?: string }> {
    try {
      // No session validation needed - customerId comes from JWT

      const comment = this.commentRepo.create({
        customerId: dto.customerId,
        propertyId: dto.propertyId,
        customerName: dto.customerName,
        customerPhone: dto.customerPhone,
        customerEmail: dto.customerEmail || '',
        comment: dto.comment,
        rating: Number(dto.rating) || 0,
      });

      const saved = await this.commentRepo.save(comment);

      const ratings = await this.commentRepo.find({ where: { propertyId: dto.propertyId } });
      const avg = ratings.reduce((sum, r) => sum + (r.rating || 0), 0) / (ratings.length || 1);

      const ratingEntity = await this.ratingRepo.findOne({ where: { propertyId: dto.propertyId } });
      if (ratingEntity) {
        ratingEntity.averageRating = avg;
        ratingEntity.reviewCount = ratings.length;
        ratingEntity.updatedAt = new Date();
        await this.ratingRepo.save(ratingEntity);
      } else {
        const newRating = this.ratingRepo.create({
          propertyId: dto.propertyId,
          averageRating: avg,
          reviewCount: ratings.length,
        });
        await this.ratingRepo.save(newRating);
      }

      return { success: true, commentId: saved.id };
    } catch (err) {
      this.logger.error(`Failed to add comment: ${(err as Error).message}`);
      throw err;
    }
  }

  async getPropertyComments(dto: { propertyId: string; page: number; limit: number }): Promise<{ comments: any[]; total: number; averageRating: number }> {
    try {
      const page = Number(dto.page) || 1;
      const limit = Number(dto.limit) || 10;

      const [comments, total] = await this.commentRepo.findAndCount({
        where: { propertyId: dto.propertyId },
        order: { createdAt: 'DESC' },
        skip: (page - 1) * limit,
        take: limit,
      });

      const rating = await this.ratingRepo.findOne({ where: { propertyId: dto.propertyId } });

      return {
        comments: comments.map(c => ({
          id: c.id,
          customerName: c.customerName,
          customerPhone: c.customerPhone,
          customerEmail: c.customerEmail,
          comment: c.comment,
          rating: c.rating,
          createdAt: c.createdAt,
        })),
        total,
        averageRating: rating?.averageRating || 0,
      };
    } catch (err) {
      this.logger.error(`Failed to get property comments: ${(err as Error).message}`);
      throw err;
    }
  }

  async getAllComments(dto: { page: number; limit: number; propertyId?: string; brokerCode?: string }): Promise<{ comments: any[]; total: number }> {
    try {
      const page = Number(dto.page) || 1;
      const limit = Number(dto.limit) || 10;

      // Reviews belong to listings, so a broker's reviews are the reviews on
      // their own properties. Done as a subquery rather than loading the
      // property ids first.
      const brokerCode = String(dto.brokerCode ?? '').trim();
      const qb = this.commentRepo.createQueryBuilder('comment').orderBy('comment.createdAt', 'DESC');

      if (dto.propertyId) {
        qb.andWhere('comment.propertyId = :propertyId', { propertyId: dto.propertyId });
      }
      if (brokerCode) {
        qb.andWhere(
          `comment.propertyId IN (SELECT p.id FROM "${this.propertyRepo.metadata.tableName}" p WHERE p."brokersUniqueCode" = :brokerCode)`,
          { brokerCode },
        );
      }

      const [comments, total] = await qb.skip((page - 1) * limit).take(limit).getManyAndCount();

      return {
        comments: comments.map(c => ({
          id: c.id,
          propertyId: c.propertyId,
          customerName: c.customerName,
          customerPhone: c.customerPhone,
          customerEmail: c.customerEmail,
          comment: c.comment,
          rating: c.rating,
          createdAt: c.createdAt,
        })),
        total,
      };
    } catch (err) {
      this.logger.error(`Failed to get all comments: ${(err as Error).message}`);
      throw err;
    }
  }

  async updateCustomerSearchCustomerId(dto: { customerId: string; deviceId?: string; sessionToken?: string }): Promise<{ success: boolean; updated: number }> {
    try {
      const deviceId = dto.deviceId || dto.sessionToken || '';
      if (!deviceId || !dto.customerId) {
        return { success: true, updated: 0 };
      }
      const result = await this.activityService.linkDeviceToCustomer(deviceId, dto.customerId);
      return {
        success: true,
        updated: result.updatedSearches + result.updatedViews,
      };
    } catch (err) {
      this.logger.error(`Failed to update customer search customerId:`, err);
      throw err;
    }
  }

  async getCustomerSearchesByCustomerId(dto: { customerId: string; page: number; limit: number }): Promise<{ searches: any[]; total: number }> {
    try {
      const page = Number(dto.page) || 1;
      const limit = Number(dto.limit) || 10;
      const [searches, total] = await this.searchRepo.findAndCount({
        where: { customerId: dto.customerId },
        order: { createdAt: 'DESC' },
        skip: (page - 1) * limit,
        take: limit,
      });
      return {
        searches: searches.map(s => ({
          id: s.id,
          customerId: s.customerId,
          query: s.query,
          location: s.location,
          radius: s.radius,
          propertyType: s.propertyType,
          deviceId: s.deviceId || '',
          listingKind: s.listingKind || 'rent',
          hasVideoTour: Boolean(s.hasVideoTour),
          // filters excluded from list response to avoid protobuf buffer overflow
          filters: null,
          resultCount: s.resultCount,
          resultPropertyIds: s.resultPropertyIdsJson ? JSON.parse(s.resultPropertyIdsJson) : [],
          createdAt: s.createdAt,
        })),
        total,
      };
    } catch (err) {
      this.logger.error(`Failed to get customer searches by customerId ${dto.customerId}:`, err);
      throw err;
    }
  }

  async getZeroResultSearches(dto: { page: number; limit: number; fromDate?: string }): Promise<{ searches: any[]; total: number }> {
    try {
      const page = Number(dto.page) || 1;
      const limit = Number(dto.limit) || 50;
      const where: any = { resultCount: 0 };

      // createdAt is a range, not an equality: matching a Date down to the
      // millisecond meant this returned nothing in practice.
      const from = dto.fromDate ? new Date(dto.fromDate) : new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
      where.createdAt = Between(from, new Date());

      const [searches, total] = await this.searchRepo.findAndCount({
        where,
        order: { createdAt: 'DESC' },
        skip: (page - 1) * limit,
        take: limit,
      });
return {
        searches: searches.map(s => ({
          id: s.id,
          customerId: s.customerId,
          query: s.query,
          location: s.location,
          radius: s.radius,
          propertyType: s.propertyType,
          deviceId: s.deviceId || '',
          listingKind: s.listingKind || 'rent',
          hasVideoTour: Boolean(s.hasVideoTour),
          // filters excluded from list response to avoid protobuf buffer overflow
          filters: null,
          resultCount: s.resultCount,
          resultPropertyIds: s.resultPropertyIdsJson ? JSON.parse(s.resultPropertyIdsJson) : [],
          createdAt: s.createdAt,
        })),
        total,
      };
    } catch (err) {
      this.logger.error(`Failed to get zero result searches:`, err);
      throw err;
    }
  }
}
