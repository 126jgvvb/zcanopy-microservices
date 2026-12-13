import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Brackets, Repository } from 'typeorm';
import { PropertyEntity } from '../../entity/property.entity';
import { toListing } from '../listing-adapter';
import type { Listing, Preference } from '../domain/types';
import type { ListingCandidatesRepository } from './listing-candidates.repository';
import { DEFAULT_RADIUS_KM, KM_PER_DEG, REACH_MULTIPLIER } from '../scoring/constants';
import { normalizeToken } from '../scoring/type-similarity';

const DEFAULT_CANDIDATE_LIMIT = 1000;

function candidateLimit(): number {
  const parsed = Number(process.env.MATCH_CANDIDATE_LIMIT ?? DEFAULT_CANDIDATE_LIMIT);
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_CANDIDATE_LIMIT;
  return Math.min(5000, Math.max(100, Math.trunc(parsed)));
}

@Injectable()
export class TypeormListingCandidatesRepository implements ListingCandidatesRepository {
  constructor(
    @InjectRepository(PropertyEntity)
    private readonly repo: Repository<PropertyEntity>,
  ) {}

  async findCandidates(pref: Preference): Promise<Listing[]> {
    const qb = this.repo
      .createQueryBuilder('property')
      .where('property.isAvailable = :isAvailable', { isAvailable: true })
      .andWhere('property.showOnLandingPage = :showOnLandingPage', { showOnLandingPage: true });

    const kind = normalizeToken(pref.listingType);
    // Only prune by rent/sale when the caller (or an active search filter)
    // actually asked for a kind. The engine's default of 'rent' exists for
    // scoring, and applying it here silently hid every sale listing — so even
    // minScore 0 never returned the whole platform.
    if (pref.requestedListingType) {
      qb.andWhere(
        `(LOWER(property.listingKind) = :listingKind${kind === 'rent' ? ' OR property.listingKind IS NULL OR LOWER(property.listingKind) = \'\'' : ''})`,
        { listingKind: kind },
      );
    }

    if (normalizeToken(pref.currency) !== 'ugx') {
      return [];
    }

    // pref.budgetMax is a *preference* (it may be inferred from history or
    // templates); scorePrice already collapses over-budget listings toward 0,
    // so the admin threshold decides whether they survive. candidateMaxPrice
    // stays reserved for genuinely hard bounds set by internal callers.
    if (pref.candidateMaxPrice != null && pref.candidateMaxPrice > 0) {
      qb.andWhere('property.price <= :candidateMaxPrice', { candidateMaxPrice: pref.candidateMaxPrice });
    }

    if (pref.candidateMinPrice != null && pref.candidateMinPrice > 0) {
      qb.andWhere('property.price >= :candidateMinPrice', { candidateMinPrice: pref.candidateMinPrice });
    }

    if (pref.requireVideoTour === true) {
      qb.andWhere(
        `property.videoUrl IS NOT NULL AND CASE WHEN jsonb_typeof((property.videoUrl)::jsonb) = 'array' THEN jsonb_array_length((property.videoUrl)::jsonb) ELSE 0 END > 0`,
      );
    }

    if (pref.excludeIds && pref.excludeIds.length > 0) {
      qb.andWhere('property.id NOT IN (:...excludeIds)', { excludeIds: pref.excludeIds });
    }

    const types = (pref.candidatePropertyTypes ?? []).map((item) => item.trim()).filter(Boolean);
    if (types.length > 0) {
      const params = Object.fromEntries(types.map((type, index) => [`candidatePropertyType${index}`, normalizeToken(type)]));
      const placeholders = types.map((_, index) => `:candidatePropertyType${index}`).join(', ');
      qb.andWhere(`LOWER(property.propertyType) IN (${placeholders})`, params);
    }

    const query = normalizeToken(pref.query ?? '');
    if (query) {
      qb.andWhere(new Brackets((textQb) => {
        textQb
          .where('property.title ILIKE :query', { query: `%${query}%` })
          .orWhere('property.description ILIKE :query', { query: `%${query}%` })
          .orWhere('property.location ILIKE :query', { query: `%${query}%` })
          .orWhere('property.subCounty ILIKE :query', { query: `%${query}%` })
          .orWhere('property.district ILIKE :query', { query: `%${query}%` })
          .orWhere('property.propertyType ILIKE :query', { query: `%${query}%` })
          .orWhere('property.brokerBrandName ILIKE :query', { query: `%${query}%` });
      }));
    }

    const candidateLocation = normalizeToken(pref.candidateLocationText ?? '');
    if (candidateLocation) {
      qb.andWhere(new Brackets((locQb) => {
        locQb
          .where('property.location ILIKE :candidateLocation', { candidateLocation: `%${candidateLocation}%` })
          .orWhere('property.subCounty ILIKE :candidateLocation', { candidateLocation: `%${candidateLocation}%` })
          .orWhere('property.district ILIKE :candidateLocation', { candidateLocation: `%${candidateLocation}%` });
      }));
    }

    const brand = normalizeToken(pref.candidateBrokerBrandName ?? '');
    if (brand) {
      qb.andWhere('property.brokerBrandName ILIKE :candidateBrokerBrandName', { candidateBrokerBrandName: `%${brand}%` });
    }

    const brokerCode = String(pref.candidateBrokerCode ?? '').trim();
    if (brokerCode) {
      qb.andWhere('property.brokersUniqueCode = :candidateBrokerCode', { candidateBrokerCode: brokerCode });
    }

    this.applyLocationFilter(qb, pref);

    // Candidate pool ceiling. The old hard 2000 forced a wide unindexed sort on
    // every recommendation call; the cap is now tunable and paired with the
    // partial index on (isAvailable, showOnLandingPage, createdAt DESC).
    qb.orderBy('property.createdAt', 'DESC').take(candidateLimit());

    const rows = await qb.getMany();
    return rows.map(toListing);
  }

  private applyLocationFilter(
    qb: ReturnType<Repository<PropertyEntity>['createQueryBuilder']>,
    pref: Preference,
  ): void {
    const loc = pref.location;
    if (!loc) return;

    // A bare device/GPS point (no caller-chosen radius, no named area) is a
    // ranking hint, not a filter. Pruning to ~3x(default) radius in SQL also
    // dropped every listing published without coordinates, since their postgis
    // field is NULL and they can match no window. scoreLocation already pushes
    // far-away listings toward 0, so the admin threshold governs them instead.
    if (loc.derived && !loc.explicitRadius) return;

    const radiusKm =
      Number.isFinite(loc.radiusKm) && loc.radiusKm != null ? Math.max(0.0001, loc.radiusKm) : DEFAULT_RADIUS_KM;
    const windowKm = REACH_MULTIPLIER * radiusKm;
    const areas = (loc.areas ?? []).map(normalizeToken).filter(Boolean);
    const district = normalizeToken(loc.district);
    const city = normalizeToken(loc.city);

    const nameClause = new Brackets((nameQb) => {
      let any = false;
      for (let i = 0; i < areas.length; i += 1) {
        const param = `area${i}`;
        nameQb[any ? 'orWhere' : 'where'](`LOWER(property.subCounty) = :${param}`, { [param]: areas[i] });
        any = true;
        nameQb.orWhere(`LOWER(property.location) = :${param}`, { [param]: areas[i] });
      }
      if (district) {
        nameQb[any ? 'orWhere' : 'where']('LOWER(property.district) = :districtName', { districtName: district });
        any = true;
      }
      if (city) {
        nameQb[any ? 'orWhere' : 'where'](`LOWER(COALESCE(NULLIF(property.district, ''), property.location, 'Kampala')) = :cityName`, { cityName: city });
        any = true;
      }
      return any;
    });

    const box = loc.box;
    const hasBox = Boolean(
      box &&
        Number.isFinite(box.latMin) &&
        Number.isFinite(box.latMax) &&
        Number.isFinite(box.lonMin) &&
        Number.isFinite(box.lonMax) &&
        box.latMax > box.latMin &&
        box.lonMax > box.lonMin,
    );
    const hasPoint = loc.lat != null && loc.lon != null;
    const latDeg = windowKm / KM_PER_DEG;
    const safeCos = Math.max(0.0001, Math.abs(Math.cos(((loc.lat ?? 0) * Math.PI) / 180)));
    const lonDeg = windowKm / (KM_PER_DEG * safeCos);

    if (hasBox && box) {
      qb.andWhere(
        `property.postgis_spatial_field IS NOT NULL
         AND (property.postgis_spatial_field->>'lat')::numeric BETWEEN :latMin AND :latMax
         AND (property.postgis_spatial_field->>'lng')::numeric BETWEEN :lonMin AND :lonMax`,
        {
          latMin: box.latMin - latDeg,
          latMax: box.latMax + latDeg,
          lonMin: box.lonMin - lonDeg,
          lonMax: box.lonMax + lonDeg,
        },
      );
      return;
    }

    if (hasPoint && (loc.explicitRadius || areas.length > 0 || district || city)) {
      qb.andWhere(new Brackets((pointQb) => {
        pointQb
          .where(
            `property.postgis_spatial_field IS NOT NULL
             AND (property.postgis_spatial_field->>'lat')::numeric BETWEEN :latMin AND :latMax
             AND (property.postgis_spatial_field->>'lng')::numeric BETWEEN :lonMin AND :lonMax`,
            {
              latMin: (loc.lat as number) - latDeg,
              latMax: (loc.lat as number) + latDeg,
              lonMin: (loc.lon as number) - lonDeg,
              lonMax: (loc.lon as number) + lonDeg,
            },
          )
          .orWhere(nameClause);
      }));
      return;
    }

    if (areas.length > 0 || district || city) {
      qb.andWhere(nameClause);
    }
  }
}
