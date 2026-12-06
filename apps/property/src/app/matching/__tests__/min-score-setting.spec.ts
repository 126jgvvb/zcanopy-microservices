import { MatchingService } from '../matching.service';
import { DEFAULT_MIN_SCORE } from '../scoring/constants';
import type { Listing, Preference } from '../domain/types';

const listedAt = new Date('2026-01-01T00:00:00.000Z');

function listing(overrides: Partial<Listing> = {}): Listing {
  return {
    id: 'L1',
    listingType: 'rent',
    propertyType: 'Studio',
    price: 200_000,
    currency: 'UGX',
    bedrooms: 1,
    bathrooms: 1,
    sizeSqm: 30,
    lat: 0.31,
    lon: 32.58,
    area: 'Kololo',
    district: 'Central',
    city: 'Kampala',
    amenities: [],
    verified: false,
    photoCount: 6,
    listedAt,
    active: true,
    ...overrides,
  };
}

const pref: Preference = {
  listingType: 'rent',
  currency: 'UGX',
  propertyTypes: ['Studio'],
  budgetMax: 250_000,
  location: { lat: 0.31, lon: 32.58, radiusKm: 5, areas: ['Kololo'] },
};

/**
 * A listing far outside every preference: real score sits between the hardcoded
 * default (40) and the configured floor, so it can only be filtered by honouring
 * the admin setting.
 */
const weak = listing({ id: 'WEAK', area: 'Munyonyo', district: 'Wakiso', city: 'Entebbe', lat: 0.25, lon: 32.68, price: 249_000, bedrooms: 3 });
const strong = listing({ id: 'STRONG' });

function service(minScore: number) {
  const settings = { getSettings: jest.fn(async () => ({ weights: {}, minScore, historyLimit: 12, enabled: true, alerts: {} })) };
  const stats = { get: jest.fn(async () => 7000) };
  return new MatchingService(
    { findCandidates: jest.fn(async () => []) } as never,
    stats as never,
    settings as never,
    { buildBehavioralProfile: jest.fn(async () => null) } as never,
    { findOne: jest.fn(async () => null) } as never,
  );
}

describe('minimum score comes from the admin setting', () => {
  it('applies the configured floor rather than DEFAULT_MIN_SCORE', async () => {
    expect(DEFAULT_MIN_SCORE).toBe(40);

    const strict = service(90);
    const result = await strict.rankWithStats([strong, weak], pref, { limit: 10, now: listedAt });
    expect(result.minScore).toBe(90);
    expect(result.items.map((item) => item.listing.id)).toEqual(['STRONG']);

    const lenient = service(0);
    const everything = await lenient.rankWithStats([strong, weak], pref, { limit: 10, now: listedAt });
    expect(everything.minScore).toBe(0);
    expect(everything.items).toHaveLength(2);
  });

  it('lets an explicit caller value win over the setting', async () => {
    const strict = service(95);
    const result = await strict.rankWithStats([strong, weak], pref, { limit: 10, minScore: 10, now: listedAt });
    expect(result.minScore).toBe(10);
    expect(result.items).toHaveLength(2);
  });

  it('treats an undefined override as "use the setting"', async () => {
    const result = await service(80).rankWithStats([strong, weak], pref, { limit: 10, minScore: undefined, now: listedAt });
    expect(result.minScore).toBe(80);
  });
});
