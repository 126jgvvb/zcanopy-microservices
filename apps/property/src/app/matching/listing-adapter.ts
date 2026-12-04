import type { PropertyEntity } from '../entity/property.entity';
import type { Listing, ListingType } from './domain/types';
import { normalizeToken } from './scoring/type-similarity';

export const DEFAULT_CURRENCY = 'UGX';

const AMENITIES: ReadonlyArray<{ slug: string; words: readonly string[] }> = [
  { slug: 'parking', words: ['parking', 'garage', 'car port', 'carport'] },
  { slug: 'security', words: ['security', 'gated', 'guard', 'guards', 'cctv'] },
  { slug: 'water_heater', words: ['water heater', 'instant shower', 'shower heater', 'heater'] },
  { slug: 'furnished', words: ['furnished', 'fully furnished', 'semi furnished'] },
  { slug: 'generator', words: ['generator', 'backup power'] },
  { slug: 'borehole', words: ['borehole', 'bore hole'] },
  { slug: 'swimming_pool', words: ['swimming pool', 'pool'] },
  { slug: 'gym', words: ['gym', 'fitness'] },
  { slug: 'elevator', words: ['elevator', 'lift', 'lifts'] },
  { slug: 'balcony', words: ['balcony', 'verandah', 'veranda'] },
  { slug: 'garden', words: ['garden', 'compound'] },
  { slug: 'tiled_floor', words: ['tiled', 'tiles'] },
  { slug: 'air_conditioning', words: ['air conditioning', 'aircon', 'ac'] },
  { slug: 'internet', words: ['internet', 'wifi', 'fibre'] },
  { slug: 'storage', words: ['storage', 'store room', 'storeroom'] },
];

function normalizeListingKind(value: string | null | undefined): ListingType {
  const raw = normalizeToken(value ?? 'rent');
  if (raw === 'sale' || raw === 'selling' || raw === 'buy' || raw === 'for sale') return 'sale';
  return 'rent';
}

function parseCoords(entity: PropertyEntity): { lat: number | null; lon: number | null } {
  const raw = entity.postgis_spatial_field as unknown;
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw) as { lat?: unknown; lng?: unknown };
      const lat = typeof parsed.lat === 'number' ? parsed.lat : Number(parsed.lat ?? NaN);
      const lng = typeof parsed.lng === 'number' ? parsed.lng : Number(parsed.lng ?? NaN);
      return {
        lat: Number.isFinite(lat) ? lat : null,
        lon: Number.isFinite(lng) ? lng : null,
      };
    } catch {
      return { lat: null, lon: null };
    }
  }

  if (raw && typeof raw === 'object') {
    const parsed = raw as { lat?: unknown; lng?: unknown };
    const lat = Number(parsed.lat ?? NaN);
    const lng = Number(parsed.lng ?? NaN);
    return {
      lat: Number.isFinite(lat) ? lat : null,
      lon: Number.isFinite(lng) ? lng : null,
    };
  }

  return { lat: null, lon: null };
}

function countArray(value: readonly unknown[] | null | undefined): number {
  return (value ?? []).filter((item) => Boolean(item)).length;
}

function derivedAmenities(entity: PropertyEntity): string[] {
  const text = normalizeToken(
    [entity.title, entity.description, entity.propertyType, entity.location, entity.subCounty, entity.district, entity.measurement]
      .filter(Boolean)
      .join(' '),
  );
  return AMENITIES.filter((amenity) => amenity.words.some((word) => text.includes(normalizeToken(word)))).map(
    (amenity) => amenity.slug,
  );
}

function inferredCity(entity: PropertyEntity): string {
  const district = normalizeToken(entity.district ?? '');
  const location = normalizeToken(entity.location ?? '');
  const combined = `${district} ${location}`;
  if (combined.includes('kampala')) return 'Kampala';
  if (combined.includes('wakiso')) return 'Wakiso';
  if (combined.includes('entebbe')) return 'Entebbe';
  if (combined.includes('jinja')) return 'Jinja';
  return district || location || 'Kampala';
}

export function toListing(entity: PropertyEntity): Listing {
  const coords = parseCoords(entity);
  const imageUrl = Array.isArray(entity.imageUrl) ? entity.imageUrl : [];
  const videoUrl = Array.isArray(entity.videoUrl) ? entity.videoUrl : [];
  const areaSqm = entity.areaSqm != null && Number.isFinite(Number(entity.areaSqm)) && Number(entity.areaSqm) > 0
    ? Number(entity.areaSqm)
    : null;
  const price = Number(entity.price ?? 0);
  const photoCount = Number(entity.photoCount ?? 0) > 0 ? Number(entity.photoCount ?? 0) : countArray(imageUrl);
  const videoCount = Number(entity.videoCount ?? 0) > 0 ? Number(entity.videoCount ?? 0) : countArray(videoUrl);
  const location = entity.location || entity.subCounty || entity.district || '';

  return {
    id: entity.id,
    listingType: normalizeListingKind(entity.listingKind),
    propertyType: entity.propertyType || 'Unknown',
    price: Number.isFinite(price) ? price : 0,
    currency: DEFAULT_CURRENCY,
    bedrooms: Number(entity.bedrooms ?? 0) || 0,
    bathrooms: Number(entity.bathrooms ?? 0) || 0,
    sizeSqm: areaSqm,
    lat: coords.lat,
    lon: coords.lon,
    area: entity.subCounty || entity.location || '',
    district: entity.district || '',
    city: inferredCity(entity),
    location,
    amenities: derivedAmenities(entity),
    verified: false,
    photoCount,
    videoCount,
    listedAt: new Date(entity.createdAt),
    active: Boolean(entity.isAvailable && (entity.showOnLandingPage ?? true)),
    title: entity.title || '',
    description: entity.description || '',
    measurement: entity.measurement ?? null,
  };
}
