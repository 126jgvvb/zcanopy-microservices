import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Between, In, Repository } from 'typeorm';
import { CustomerSearchEntity } from '../entity/customer-search.entity';
import { PropertyEntity } from '../entity/property.entity';
import { RecommendationProfileEntity } from '../matching/entity/recommendation-profile.entity';
import { DeviceIdentityEntity } from './entity/device-identity.entity';
import { PropertyViewEntity } from './entity/property-view.entity';
import { UserSessionEntity } from './entity/user-session.entity';
import { FunnelEventEntity } from './entity/funnel-event.entity';
import { SessionService } from './session.service';
import { toListing } from '../matching/listing-adapter';
import type { BehavioralProfile, ListingType } from '../matching/domain/types';

export interface RecordViewDto {
  propertyId: string;
  deviceId?: string | null;
  customerId?: string | null;
  source?: string | null;
}

export interface RecordSearchActivityDto {
  deviceId?: string | null;
  listingKind?: string | null;
  hasVideoTour?: boolean | null;
}

function normalizeId(value: unknown): string {
  return String(value ?? '').trim();
}

function median(values: number[]): number | undefined {
  const sorted = values.filter((value) => Number.isFinite(value)).sort((a, b) => a - b);
  if (!sorted.length) return undefined;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function mode(values: string[]): string | undefined {
  const counts = new Map<string, number>();
  for (const value of values) {
    if (!value) continue;
    counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  let best: string | undefined;
  let bestCount = -1;
  for (const [value, count] of counts) {
    if (count > bestCount) {
      best = value;
      bestCount = count;
    }
  }
  return best;
}

function topValues(values: string[], max: number): string[] {
  const counts = new Map<string, number>();
  values.forEach((value, index) => {
    if (!value) return;
    counts.set(value, (counts.get(value) ?? 0) + (1 / (index + 1)));
  });
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([value]) => value)
    .slice(0, max);
}

function parseFilters(raw: string | null | undefined): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function numberOr(value: unknown, fallback = 0): number {
  const parsed = Number(value ?? fallback);
  return Number.isFinite(parsed) ? parsed : fallback;
}

@Injectable()
export class ActivityService {
  constructor(
    @InjectRepository(PropertyViewEntity)
    private readonly viewRepo: Repository<PropertyViewEntity>,
    @InjectRepository(DeviceIdentityEntity)
    private readonly deviceRepo: Repository<DeviceIdentityEntity>,
    @InjectRepository(CustomerSearchEntity)
    private readonly searchRepo: Repository<CustomerSearchEntity>,
    @InjectRepository(RecommendationProfileEntity)
    private readonly profileRepo: Repository<RecommendationProfileEntity>,
    @InjectRepository(PropertyEntity)
    private readonly propertyRepo: Repository<PropertyEntity>,
    @InjectRepository(UserSessionEntity)
    private readonly userSessionRepo: Repository<UserSessionEntity>,
    @InjectRepository(FunnelEventEntity)
    private readonly funnelRepo: Repository<FunnelEventEntity>,
    private readonly sessions: SessionService,
  ) {}

  async touchDevice(deviceId: string, customerId?: string | null): Promise<DeviceIdentityEntity | null> {
    const cleanDevice = normalizeId(deviceId);
    const cleanCustomer = normalizeId(customerId);
    if (!cleanDevice) return null;

    let device = await this.deviceRepo.findOne({ where: { deviceId: cleanDevice } });
    if (!device) {
      device = this.deviceRepo.create({ deviceId: cleanDevice, customerId: cleanCustomer || null });
      return this.deviceRepo.save(device);
    }

    let changed = false;
    if (cleanCustomer && !device.customerId) {
      device.customerId = cleanCustomer;
      device.linkedAt = new Date();
      changed = true;
    }
    if (!device.customerId && device.id) changed = false;
    return changed ? this.deviceRepo.save(device) : device;
  }

  async linkDeviceToCustomer(
    deviceId: string,
    customerId: string,
  ): Promise<{ updatedSearches: number; updatedViews: number; updatedSessions: number }> {
    const cleanDevice = normalizeId(deviceId);
    const cleanCustomer = normalizeId(customerId);
    if (!cleanDevice || !cleanCustomer) return { updatedSearches: 0, updatedViews: 0, updatedSessions: 0 };

    await this.touchDevice(cleanDevice, cleanCustomer);
    const updatedSessions = await this.sessions.linkDevice(cleanDevice, cleanCustomer).catch(() => 0);

    const searchUpdate = await this.searchRepo
      .createQueryBuilder()
      .update(CustomerSearchEntity)
      .set({ customerId: cleanCustomer })
      .where('deviceId = :deviceId', { deviceId: cleanDevice })
      .andWhere('customerId = :empty', { empty: '' })
      .execute();

    const viewUpdate = await this.viewRepo
      .createQueryBuilder()
      .update(PropertyViewEntity)
      .set({ customerId: cleanCustomer })
      .where('deviceId = :deviceId', { deviceId: cleanDevice })
      .andWhere('(customerId IS NULL OR customerId = :empty)', { empty: '' })
      .execute();

    return {
      updatedSearches: Number(searchUpdate.affected ?? 0),
      updatedViews: Number(viewUpdate.affected ?? 0),
      updatedSessions,
    };
  }

  async recordView(dto: RecordViewDto): Promise<{ success: boolean; id?: string; deduplicated?: boolean }> {
    const deviceId = normalizeId(dto.deviceId);
    const customerId = normalizeId(dto.customerId);
    if (!deviceId && !customerId) return { success: false };
    if (deviceId) await this.touchDevice(deviceId, customerId);

    const property = await this.propertyRepo.findOne({ where: { id: dto.propertyId } });
    if (!property) return { success: false };

    const listing = toListing(property);
    const source = normalizeId(dto.source) || 'details';

    // The details screen is recorded twice per open today: once by the mobile
    // `/activity/viewed` call and once by the details gRPC read itself. Collapse
    // repeats of the same listing by the same identity so view counts mean
    // "a user looked at this" instead of "two requests arrived".
    const recent = await this.viewRepo.findOne({
      where: {
        propertyId: property.id,
        createdAt: Between(new Date(Date.now() - 5 * 60_000), new Date()),
        ...(deviceId ? { deviceId } : { customerId }),
      },
      order: { createdAt: 'DESC' },
    });

    let savedId = recent?.id;
    if (!recent) {
      const saved = await this.viewRepo.save(
        this.viewRepo.create({
          propertyId: property.id,
          deviceId: deviceId || null,
          customerId: customerId || null,
          source,
          title: property.title,
          propertyType: property.propertyType,
          listingKind: listing.listingType,
          location: property.location,
          subCounty: property.subCounty,
          district: property.district,
          lat: listing.lat,
          lng: listing.lon,
          bedrooms: property.bedrooms,
          bathrooms: property.bathrooms,
          measurement: property.measurement,
          areaSqm: property.areaSqm,
          price: property.price,
        }),
      );
      savedId = saved.id;
    }

    await this.sessions.recordOnce({
      deviceId: deviceId || null,
      customerId: customerId || null,
      city: property.district,
      area: property.subCounty || property.location,
      event: { stage: 'details_view', propertyId: property.id, metadata: { source } },
      windowMinutes: 10,
    });

    return { success: true, id: savedId, deduplicated: Boolean(recent) };
  }

  async enrichSearchDto<T extends { deviceId?: string; listingKind?: string; hasVideoTour?: boolean }>(dto: T): Promise<T & RecordSearchActivityDto> {
    return {
      ...dto,
      deviceId: normalizeId(dto.deviceId) || null,
      listingKind: normalizeId(dto.listingKind) || 'rent',
      hasVideoTour: Boolean(dto.hasVideoTour),
    };
  }

  async getRecentViews(deviceId: string | null, customerId: string | null, limit: number): Promise<PropertyViewEntity[]> {
    const qb = this.viewRepo.createQueryBuilder('view').orderBy('view.createdAt', 'DESC').take(limit);
    if (customerId) {
      qb.where('view.customerId = :customerId', { customerId });
    }
    if (deviceId) {
      const condition = customerId ? 'OR view.deviceId = :deviceId' : 'view.deviceId = :deviceId';
      qb.andWhere(`(${condition})`, { deviceId });
    }
    if (!deviceId && !customerId) return [];
    return qb.getMany();
  }

  async getRecentSearches(deviceId: string | null, customerId: string | null, limit: number): Promise<CustomerSearchEntity[]> {
    if (!deviceId && !customerId) return [];
    const qb = this.searchRepo.createQueryBuilder('search').orderBy('search.createdAt', 'DESC').take(limit);
    if (customerId) {
      qb.where('search.customerId = :customerId', { customerId });
    }
    if (deviceId) {
      const condition = customerId ? 'OR search.deviceId = :deviceId' : 'search.deviceId = :deviceId';
      qb.andWhere(`(${condition})`, { deviceId });
    }
    return qb.getMany();
  }

  async getRecentViewsPaged(dto: {
    deviceId?: string | null;
    customerId?: string | null;
    propertyId?: string | null;
    source?: string | null;
    page?: number;
    limit?: number;
  }): Promise<{ views: PropertyViewEntity[]; total: number; page: number; limit: number }> {
    const page = Math.max(1, Number(dto.page) || 1);
    const limit = Math.max(1, Math.min(100, Number(dto.limit) || 20));
    const deviceId = normalizeId(dto.deviceId);
    const customerId = normalizeId(dto.customerId);
    const propertyId = normalizeId(dto.propertyId);
    const source = normalizeId(dto.source);

    const qb = this.viewRepo
      .createQueryBuilder('view')
      .orderBy('view.createdAt', 'DESC')
      .skip((page - 1) * limit)
      .take(limit);

    if (customerId && deviceId) {
      qb.where('(view.customerId = :customerId OR view.deviceId = :deviceId)', { customerId, deviceId });
    } else if (customerId) {
      qb.where('view.customerId = :customerId', { customerId });
    } else if (deviceId) {
      qb.where('view.deviceId = :deviceId', { deviceId });
    }

    if (propertyId) {
      qb.andWhere('view.propertyId = :propertyId', { propertyId });
    }
    if (source) {
      qb.andWhere('LOWER(view.source) = :source', { source: source.toLowerCase() });
    }

    const [views, total] = await qb.getManyAndCount();
    return { views, total, page, limit };
  }

  async listDeviceProfiles(dto: {
    deviceId?: string | null;
    customerId?: string | null;
    templateKey?: string | null;
    linkedOnly?: boolean;
    page?: number;
    limit?: number;
  }): Promise<{
    profiles: Array<{
      deviceId: string;
      customerId: string;
      templateKey: string;
      firstSeenAt: Date;
      lastSeenAt: Date;
      linkedAt: Date | null;
      viewCount: number;
      searchCount: number;
    }>;
    total: number;
    page: number;
    limit: number;
  }> {
    const page = Math.max(1, Number(dto.page) || 1);
    const limit = Math.max(1, Math.min(100, Number(dto.limit) || 20));
    const deviceId = normalizeId(dto.deviceId);
    const customerId = normalizeId(dto.customerId);
    const templateKey = normalizeId(dto.templateKey);
    const linkedOnly = Boolean(dto.linkedOnly);

    const qb = this.deviceRepo
      .createQueryBuilder('device')
      .orderBy('device.lastSeenAt', 'DESC')
      .skip((page - 1) * limit)
      .take(limit);

    if (deviceId) {
      qb.where('device.deviceId = :deviceId', { deviceId });
    }
    if (customerId) {
      qb.andWhere('device.customerId = :customerId', { customerId });
    }
    if (templateKey) {
      qb.andWhere('LOWER(device.templateKey) = :templateKey', { templateKey: templateKey.toLowerCase() });
    }
    if (linkedOnly) {
      qb.andWhere('device.customerId IS NOT NULL');
    }

    const [devices, total] = await qb.getManyAndCount();
    const profiles = await Promise.all(
      devices.map(async (device) => {
        const [viewCount, searchCount] = await Promise.all([
          this.viewRepo.count({ where: { deviceId: device.deviceId } }),
          this.searchRepo.count({ where: { deviceId: device.deviceId } }),
        ]);
        return {
          deviceId: device.deviceId,
          customerId: device.customerId || '',
          templateKey: device.templateKey || '',
          firstSeenAt: device.firstSeenAt,
          lastSeenAt: device.lastSeenAt,
          linkedAt: device.linkedAt,
          viewCount,
          searchCount,
        };
      }),
    );

    return { profiles, total, page, limit };
  }

  async getTemplate(deviceId: string | null, customerId: string | null): Promise<RecommendationProfileEntity | DeviceIdentityEntity | null> {
    const cleanCustomer = normalizeId(customerId);
    const cleanDevice = normalizeId(deviceId);
    if (cleanCustomer) {
      const profile = await this.profileRepo.findOne({ where: { customerId: cleanCustomer } });
      if (profile) return profile;
    }
    if (cleanDevice) {
      const device = await this.deviceRepo.findOne({ where: { deviceId: cleanDevice } });
      if (device?.templateKey) return device;
    }
    return null;
  }

  async setActiveTemplate(deviceId: string | null, customerId: string | null, templateKey: string, source: string): Promise<boolean> {
    const cleanDevice = normalizeId(deviceId);
    const cleanCustomer = normalizeId(customerId);
    const key = normalizeId(templateKey);
    let updated = false;

    if (cleanCustomer) {
      let profile = await this.profileRepo.findOne({ where: { customerId: cleanCustomer } });
      if (!profile) profile = this.profileRepo.create({ customerId: cleanCustomer });
      profile.templateKey = key;
      profile.source = normalizeId(source) || 'onboarding';
      await this.profileRepo.save(profile);
      updated = true;
    }

    if (cleanDevice) {
      const device = await this.touchDevice(cleanDevice, cleanCustomer);
      if (device) {
        device.templateKey = key;
        await this.deviceRepo.save(device);
        updated = true;
      }
    }

    return updated;
  }

  async buildBehavioralProfile(
    deviceId: string | null,
    customerId: string | null,
    limit: number,
  ): Promise<BehavioralProfile | null> {
    const cleanDevice = normalizeId(deviceId);
    const cleanCustomer = normalizeId(customerId);
    if (!cleanDevice && !cleanCustomer) return null;

    const safeLimit = Math.max(1, Math.min(50, Number(limit) || 12));
    const [views, searches] = await Promise.all([
      this.getRecentViews(cleanDevice || null, cleanCustomer || null, safeLimit),
      this.getRecentSearches(cleanDevice || null, cleanCustomer || null, safeLimit),
    ]);

    const recordCount = views.length + searches.length;
    if (recordCount === 0) return null;

    const viewPropertyIds = [...new Set(views.map((view) => view.propertyId))].slice(0, safeLimit);
    const propertyRows = viewPropertyIds.length
      ? await this.propertyRepo.find({ where: { id: In(viewPropertyIds) } })
      : [];

    const listings = propertyRows.map(toListing);
    const listingPropertyTypes = listings.map((listing) => String(listing.propertyType || '').trim()).filter(Boolean);
    const viewPropertyTypes = views.map((view) => normalizeId(view.propertyType)).filter(Boolean);
    const searchTypes = searches
      .map((search) => normalizeId(search.propertyType))
      .filter(Boolean);

    const propertyTypes = topValues([...viewPropertyTypes, ...listingPropertyTypes, ...searchTypes], 2);
    const listingKinds = views.map((view) => normalizeId(view.listingKind)).filter(Boolean);
    const searchKinds = searches.map((search) => normalizeId(search.listingKind)).filter(Boolean);
    const prices = [
      ...views.map((view) => numberOr(view.price)).filter((value) => value > 0),
      ...listings.map((listing) => listing.price).filter((value) => value > 0),
    ];
    const sizes = [
      ...views.map((view) => numberOr(view.areaSqm)).filter((value) => value > 0),
      ...listings.map((listing) => listing.sizeSqm ?? 0).filter((value) => value > 0),
    ];
    const beds = views.map((view) => numberOr(view.bedrooms)).filter((value) => value > 0);
    const baths = views.map((view) => numberOr(view.bathrooms)).filter((value) => value > 0);
    const areas = topValues(
      views.map((view) => normalizeId(view.subCounty || view.location)).filter(Boolean),
      3,
    );
    const districts = topValues(
      views.map((view) => normalizeId(view.district)).filter(Boolean),
      2,
    );
    const coords = views
      .filter((view) => view.lat != null && view.lng != null)
      .slice(0, Math.max(1, Math.floor(safeLimit / 2)))
      .map((view) => ({ lat: view.lat as number, lon: view.lng as number }));
    const amenities = topValues(listings.flatMap((listing) => listing.amenities), 5);
    const query = normalizeId(mode([...searches.map((search) => normalizeId(search.query)), ...searches.map((search) => normalizeId(parseFilters(search.filtersJson).query as string))].filter(Boolean)));
    const price = median(prices);
    const sizeSqm = median(sizes);
    const bedrooms = median(beds);
    const bathrooms = median(baths);
    const lat = coords.length ? coords.reduce((sum, item) => sum + item.lat, 0) / coords.length : undefined;
    const lon = coords.length ? coords.reduce((sum, item) => sum + item.lon, 0) / coords.length : undefined;
    const kind = normalizeId(mode([...listingKinds, ...searchKinds])) as ListingType | undefined;

    return {
      propertyTypes: propertyTypes.length ? propertyTypes : undefined,
      listingType: kind === 'sale' ? 'sale' : kind === 'rent' ? 'rent' : undefined,
      bedrooms: bedrooms != null ? Math.round(bedrooms) : undefined,
      bathrooms: bathrooms != null ? Math.round(bathrooms) : undefined,
      price: price ?? undefined,
      sizeSqm: sizeSqm ?? undefined,
      lat: lat ?? undefined,
      lon: lon ?? undefined,
      areas: areas.length ? areas : undefined,
      district: districts[0],
      city: districts[0] || 'Kampala',
      amenities: amenities.length ? amenities : undefined,
      query: query || undefined,
    };
  }

  /**
   * Per-customer device rollups for the admin customer list. One grouped pass
   * for the whole page — the list must not fan out to N queries per row.
   */
  async getDeviceSummaries(
    customerIds: readonly string[],
  ): Promise<
    Array<{
      customerId: string;
      deviceIds: string[];
      linkedDeviceCount: number;
      sessionCount: number;
      searchCount: number;
      viewCount: number;
      convertedSessions: number;
      lastSeenAt: Date | null;
    }>
  > {
    const ids = [...new Set(customerIds.map((id) => normalizeId(id)).filter(Boolean))];
    if (!ids.length) return [];

    const [devices, sessionRows] = await Promise.all([
      this.deviceRepo.find({ where: { customerId: In(ids) } }),
      this.userSessionRepo
        .createQueryBuilder('session')
        .select('session.customerId', 'customerId')
        .addSelect('COUNT(session.id)', 'sessions')
        .addSelect('SUM(session.searchCount)', 'searches')
        .addSelect('SUM(session.viewCount)', 'views')
        .addSelect('SUM(CASE WHEN session.converted THEN 1 ELSE 0 END)', 'converted')
        .addSelect('MAX(session.lastSeenAt)', 'lastSeen')
        .where('session.customerId IN (:...ids)', { ids })
        .groupBy('session.customerId')
        .getRawMany<{
          customerId: string;
          sessions: string;
          searches: string;
          views: string;
          converted: string;
          lastSeen: Date | string | null;
        }>(),
    ]);

    const byCustomer = new Map(
      ids.map((id) => [
        id,
        {
          customerId: id,
          deviceIds: [] as string[],
          linkedDeviceCount: 0,
          sessionCount: 0,
          searchCount: 0,
          viewCount: 0,
          convertedSessions: 0,
          lastSeenAt: null as Date | null,
        },
      ]),
    );

    for (const device of devices) {
      const row = device.customerId ? byCustomer.get(device.customerId) : undefined;
      if (!row) continue;
      row.deviceIds.push(device.deviceId);
      row.linkedDeviceCount += 1;
      if (!row.lastSeenAt || new Date(device.lastSeenAt) > row.lastSeenAt) row.lastSeenAt = new Date(device.lastSeenAt);
    }

    for (const raw of sessionRows) {
      const row = byCustomer.get(String(raw.customerId ?? ''));
      if (!row) continue;
      row.sessionCount = Number(raw.sessions ?? 0);
      row.searchCount = Number(raw.searches ?? 0);
      row.viewCount = Number(raw.views ?? 0);
      row.convertedSessions = Number(raw.converted ?? 0);
      if (raw.lastSeen) {
        const seen = new Date(raw.lastSeen);
        if (!row.lastSeenAt || seen > row.lastSeenAt) row.lastSeenAt = seen;
      }
    }

    return [...byCustomer.values()];
  }

  /**
   * Everything one customer touched, grouped by the device that did it. Drives
   * the admin customer tree: account -> devices -> sessions -> searches/views.
   * Reads are bounded per section so a heavy account cannot blow the response or
   * the container heap.
   */
  async getActivityGraph(
    customerId: string,
    opts: { perSection?: number; includeEvents?: boolean } = {},
  ): Promise<{
    totals: Record<string, number>;
    devices: Array<{
      deviceId: string;
      firstSeenAt: Date | null;
      lastSeenAt: Date | null;
      linkedAt: Date | null;
      templateKey: string;
      sessionCount: number;
      searchCount: number;
      viewCount: number;
      eventCount: number;
      convertedSessions: number;
      stages: Record<string, number>;
      hasPush: boolean;
    }>;
    sessions: UserSessionEntity[];
    searches: CustomerSearchEntity[];
    views: PropertyViewEntity[];
    events: FunnelEventEntity[];
  }> {
    const id = normalizeId(customerId);
    const perSection = Math.max(1, Math.min(500, Number(opts.perSection) || 120));
    if (!id) {
      return { totals: {}, devices: [], sessions: [], searches: [], views: [], events: [] };
    }

    const [deviceRows, sessionRows, searchRows, viewRows, eventRows] = await Promise.all([
      this.deviceRepo.find({ where: { customerId: id } }),
      this.userSessionRepo.find({ where: { customerId: id }, order: { lastSeenAt: 'DESC' }, take: perSection }),
      this.searchRepo.find({ where: { customerId: id }, order: { createdAt: 'DESC' }, take: perSection }),
      this.viewRepo.find({ where: { customerId: id }, order: { createdAt: 'DESC' }, take: perSection }),
      opts.includeEvents === false
        ? Promise.resolve([] as FunnelEventEntity[])
        : this.funnelRepo.find({ where: { customerId: id }, order: { createdAt: 'DESC' }, take: perSection * 2 }),
    ]);

    // Activity recorded before a device was linked carries no customerId on the
    // row, so pull those in through the device ids we now know about.
    const knownDevices = [...new Set(deviceRows.map((device) => device.deviceId))];
    if (knownDevices.length) {
      const [orphanSearches, orphanViews, orphanSessions] = await Promise.all([
        this.searchRepo
          .createQueryBuilder('search')
          .where('search.customerId = :empty', { empty: '' })
          .andWhere('search.deviceId IN (:...knownDevices)', { knownDevices })
          .orderBy('search.createdAt', 'DESC')
          .take(perSection)
          .getMany(),
        this.viewRepo
          .createQueryBuilder('view')
          .where('(view.customerId IS NULL OR view.customerId = :empty)', { empty: '' })
          .andWhere('view.deviceId IN (:...knownDevices)', { knownDevices })
          .orderBy('view.createdAt', 'DESC')
          .take(perSection)
          .getMany(),
        this.userSessionRepo
          .createQueryBuilder('session')
          .where('session.customerId IS NULL')
          .andWhere('session.deviceId IN (:...knownDevices)', { knownDevices })
          .orderBy('session.lastSeenAt', 'DESC')
          .take(perSection)
          .getMany(),
      ]);
      searchRows.push(...orphanSearches);
      viewRows.push(...orphanViews);
      sessionRows.push(...orphanSessions);
    }

    const bucket = new Map<string, {
      deviceId: string;
      firstSeenAt: Date | null;
      lastSeenAt: Date | null;
      linkedAt: Date | null;
      templateKey: string;
      sessionCount: number;
      searchCount: number;
      viewCount: number;
      eventCount: number;
      convertedSessions: number;
      stages: Record<string, number>;
      hasPush: boolean;
    }>();

    const stamp = (device: DeviceIdentityEntity) => {
      const existing = bucket.get(device.deviceId);
      if (existing) return existing;
      const created = {
        deviceId: device.deviceId,
        firstSeenAt: device.firstSeenAt ? new Date(device.firstSeenAt) : null,
        lastSeenAt: device.lastSeenAt ? new Date(device.lastSeenAt) : null,
        linkedAt: device.linkedAt ? new Date(device.linkedAt) : null,
        templateKey: device.templateKey || '',
        sessionCount: 0,
        searchCount: 0,
        viewCount: 0,
        eventCount: 0,
        convertedSessions: 0,
        stages: {} as Record<string, number>,
        hasPush: false,
      };
      bucket.set(device.deviceId, created);
      return created;
    };

    for (const device of deviceRows) stamp(device);

    type DeviceRow = NonNullable<ReturnType<typeof stamp>>;

    // Activity can carry a device id that was never registered in
    // device_identities (older app builds); the tree still shows it rather than
    // silently dropping the customer's history.
    const touch = (deviceId: string | null | undefined, seed?: Partial<DeviceRow>): DeviceRow | null => {
      const key = normalizeId(deviceId);
      if (!key) return null;
      const known = bucket.get(key);
      if (known) return known;
      const created: DeviceRow = {
        deviceId: key,
        firstSeenAt: seed?.firstSeenAt ?? null,
        lastSeenAt: seed?.lastSeenAt ?? null,
        linkedAt: null,
        templateKey: seed?.templateKey ?? '',
        sessionCount: 0,
        searchCount: 0,
        viewCount: 0,
        eventCount: 0,
        convertedSessions: 0,
        stages: {},
        hasPush: false,
      };
      bucket.set(key, created);
      return created;
    };

    for (const session of sessionRows) {
      const row = touch(session.deviceId, {
        firstSeenAt: new Date(session.startedAt),
        lastSeenAt: new Date(session.lastSeenAt),
        templateKey: session.templateKey || '',
      });
      if (!row) continue;
      row.sessionCount += 1;
      if (session.converted) row.convertedSessions += 1;
      row.stages[session.stageReached] = (row.stages[session.stageReached] ?? 0) + 1;
    }

    for (const search of searchRows) {
      const row = touch(search.deviceId);
      if (row) row.searchCount += 1;
    }
    for (const view of viewRows) {
      const row = touch(view.deviceId);
      if (row) row.viewCount += 1;
    }
    for (const event of eventRows) {
      const row = touch(event.deviceId);
      if (row) {
        row.eventCount += 1;
        row.stages[event.stage] = (row.stages[event.stage] ?? 0) + 1;
      }
    }

    const devices = [...bucket.values()].sort(
      (a, b) => new Date(b.lastSeenAt ?? 0).getTime() - new Date(a.lastSeenAt ?? 0).getTime(),
    );

    return {
      totals: {
        devices: devices.length,
        sessions: sessionRows.length,
        searches: searchRows.length,
        views: viewRows.length,
        events: eventRows.length,
        converted: sessionRows.filter((session) => session.converted).length,
      },
      devices,
      sessions: sessionRows,
      searches: searchRows,
      views: viewRows,
      events: eventRows,
    };
  }
}
