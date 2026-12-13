import { BadRequestException } from '@nestjs/common';
import type { BoundingBox, LocationPreference, Preference, Weights } from '../domain/types';

export interface RecommendationQueryInput {
  pref: Preference;
  minScore?: number;
  limit?: number;
  offset?: number;
  deviceId?: string | null;
  customerId?: string | null;
  personalize?: boolean;
  strictPropertyType?: boolean;
  strictMinPrice?: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function optionalString(value: unknown, field: string, required = false): string | undefined {
  if (value == null) {
    if (required) throw new BadRequestException(`${field} is required`);
    return undefined;
  }
  const text = String(value).trim();
  if (!text && required) throw new BadRequestException(`${field} is required`);
  return text || undefined;
}

function optionalNumber(value: unknown, field: string, opts: { required?: boolean; min?: number; max?: number; integer?: boolean; positive?: boolean } = {}): number | undefined {
  if (value == null || value === '') {
    if (opts.required) throw new BadRequestException(`${field} is required`);
    return undefined;
  }
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) throw new BadRequestException(`${field} must be a number`);
  if (opts.integer && !Number.isInteger(parsed)) throw new BadRequestException(`${field} must be an integer`);
  if (opts.positive && parsed <= 0) throw new BadRequestException(`${field} must be greater than zero`);
  if (opts.min != null && parsed < opts.min) throw new BadRequestException(`${field} must be at least ${opts.min}`);
  if (opts.max != null && parsed > opts.max) throw new BadRequestException(`${field} must be at most ${opts.max}`);
  return parsed;
}

function optionalBoolean(value: unknown, fallback = false): boolean {
  if (value == null || value === '') return fallback;
  if (typeof value === 'boolean') return value;
  return ['1', 'true', 'yes', 'y', 'on'].includes(String(value).trim().toLowerCase());
}

function stringArray(value: unknown, field: string): string[] | undefined {
  if (value == null) return undefined;
  const list = Array.isArray(value) ? value : [value];
  const clean = list.map((item) => String(item ?? '').trim()).filter(Boolean);
  if (clean.length === 0) return undefined;
  if (clean.some((item) => item.length > 80)) throw new BadRequestException(`${field} values are too long`);
  return clean;
}

function parseBoundingBox(value: unknown): BoundingBox | undefined {
  if (value == null) return undefined;
  if (!isRecord(value)) throw new BadRequestException('location.box must be an object');
  const latMin = optionalNumber(value.latMin, 'location.box.latMin', { required: true, min: -90, max: 90 });
  const latMax = optionalNumber(value.latMax, 'location.box.latMax', { required: true, min: -90, max: 90 });
  const lonMin = optionalNumber(value.lonMin, 'location.box.lonMin', { required: true, min: -180, max: 180 });
  const lonMax = optionalNumber(value.lonMax, 'location.box.lonMax', { required: true, min: -180, max: 180 });
  if (latMin == null || latMax == null || lonMin == null || lonMax == null) {
    throw new BadRequestException('location.box requires all coordinates');
  }
  if (latMin >= latMax) throw new BadRequestException('location.box.latMin must be less than latMax');
  if (lonMin >= lonMax) throw new BadRequestException('location.box.lonMin must be less than lonMax');
  return { latMin, latMax, lonMin, lonMax };
}

function parseLocation(value: unknown): LocationPreference | undefined {
  if (value == null) return undefined;
  if (!isRecord(value)) throw new BadRequestException('location must be an object');
  const box = parseBoundingBox(value.box);
  const lat = optionalNumber(value.lat, 'location.lat', { min: -90, max: 90 });
  const lon = optionalNumber(value.lon, 'location.lon', { min: -180, max: 180 });
  const radiusKm = optionalNumber(value.radiusKm ?? value.radius, 'location.radiusKm', { min: 0.1, max: 50 });
  const hasExplicitRadius = radiusKm != null || value.hasRadius === true;
  const areas = stringArray(value.areas, 'location.areas');
  const district = optionalString(value.district, 'location.district');
  const city = optionalString(value.city, 'location.city');
  if ((lat == null) !== (lon == null)) throw new BadRequestException('location.lat and location.lon must be provided together');
  return { lat, lon, radiusKm: radiusKm ?? 3, areas, district, city, box, explicitRadius: hasExplicitRadius };
}

function parseWeights(value: unknown): Partial<Weights> | undefined {
  if (value == null) return undefined;
  if (!isRecord(value)) throw new BadRequestException('weights must be an object');
  const keys: ReadonlyArray<keyof Weights> = ['location', 'price', 'bedrooms', 'propertyType', 'bathrooms', 'size', 'amenities', 'textSearch', 'personalization'];
  const out: Partial<Weights> = {};
  for (const key of keys) {
    const parsed = optionalNumber(value[key], `weights.${key}`, { min: 0, max: 1 });
    if (parsed != null) (out as Record<string, number>)[key] = parsed;
  }
  return out;
}

function normalizeCurrency(value: string | undefined): string {
  if (!value) throw new BadRequestException('currency is required');
  const clean = value.toUpperCase();
  if (!/^[A-Z]{3}$/.test(clean)) throw new BadRequestException('currency must be 3 uppercase letters');
  return clean;
}

function normalizeListingType(value: unknown): 'rent' | 'sale' | undefined {
  const raw = optionalString(value, 'listingType');
  if (!raw) return undefined;
  const clean = raw.trim().toLowerCase();
  if (clean === 'rent' || clean === 'rental' || clean === 'let') return 'rent';
  if (clean === 'sale' || clean === 'selling' || clean === 'buy' || clean === 'for sale') return 'sale';
  throw new BadRequestException('listingType must be rent or sale');
}

export function parseRecommendationRequest(body: unknown): RecommendationQueryInput {
  if (!isRecord(body)) throw new BadRequestException('Request body must be an object');
  const requestedListingType = normalizeListingType(body.listingType ?? body.listingKind);
  const listingType: 'rent' | 'sale' = requestedListingType ?? 'rent';
  const currency = normalizeCurrency(optionalString(body.currency, 'currency') ?? 'UGX');
  const budgetMin = optionalNumber(body.budgetMin ?? body.minPrice, 'budgetMin', { min: 0 });
  const budgetMax = optionalNumber(body.budgetMax ?? body.maxPrice, 'budgetMax', { min: 0 });
  if (budgetMin != null && budgetMax != null && budgetMin > budgetMax) {
    throw new BadRequestException('budgetMin must be less than or equal to budgetMax');
  }
  const bedrooms = optionalNumber(body.bedrooms, 'bedrooms', { integer: true, min: 0 });
  const bathrooms = optionalNumber(body.bathrooms, 'bathrooms', { integer: true, min: 0 });
  const minSizeSqm = optionalNumber(body.minSizeSqm, 'minSizeSqm', { positive: true });
  const propertyTypes = stringArray(body.propertyTypes ?? body.propertyType, 'propertyTypes');
  const amenities = stringArray(body.amenities, 'amenities');
  const mustHaveAmenities = stringArray(body.mustHaveAmenities, 'mustHaveAmenities');
  const location = parseLocation(body.location);
  const weights = parseWeights(body.weights);
  const minScore = optionalNumber(body.minScore, 'minScore', { min: 0, max: 100 });
  const limit = optionalNumber(body.limit, 'limit', { integer: true, min: 1, max: 200 });
  const offset = optionalNumber(body.offset, 'offset', { integer: true, min: 0 });
  const deviceId = optionalString(body.deviceId, 'deviceId');
  const customerId = optionalString(body.customerId, 'customerId');
  const personalize = optionalBoolean(body.personalize, true);
  const query = optionalString(body.query, 'query');

  const pref: Preference = {
    listingType,
    requestedListingType: requestedListingType != null,
    currency,
    propertyTypes,
    budgetMin,
    budgetMax,
    bedrooms,
    bathrooms,
    minSizeSqm,
    location,
    amenities,
    mustHaveAmenities,
    weights,
    query,
    deviceId,
    customerId,
  };

  return {
    pref,
    minScore,
    limit,
    offset,
    deviceId: deviceId ?? null,
    customerId: customerId ?? null,
    personalize,
    strictPropertyType: optionalBoolean(body.strictPropertyType, true),
    strictMinPrice: optionalBoolean(body.strictMinPrice, true),
  };
}

export function preferenceFromRequest(input: RecommendationQueryInput): Preference {
  return {
    ...input.pref,
    candidatePropertyTypes: input.strictPropertyType ? input.pref.propertyTypes : undefined,
    candidateMinPrice: input.strictMinPrice ? input.pref.budgetMin : undefined,
    candidateMaxPrice: input.pref.budgetMax,
  };
}
