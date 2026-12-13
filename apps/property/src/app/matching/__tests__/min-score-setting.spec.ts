import { MatchingService } from '../matching.service';
import { aggregateParts } from '../scoring/score-listing';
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

  it('treats null as "use the setting", not as an explicit zero', async () => {
    const result = await service(80).rankWithStats([strong, weak], pref, { limit: 10, minScore: null as unknown as undefined, now: listedAt });
    expect(result.minScore).toBe(80);
  });
});

describe('rankListings threshold + page reporting', () => {
  function ranker(minScore: number, enabled = true) {
    const settings = { getSettings: jest.fn(async () => ({ weights: {}, minScore, historyLimit: 12, enabled, alerts: {} })) };
    const stats = { get: jest.fn(async () => 7000) };
    return new MatchingService(
      { findCandidates: jest.fn(async () => []) } as never,
      stats as never,
      settings as never,
      { buildBehavioralProfile: jest.fn(async () => null) } as never,
      { findOne: jest.fn(async () => null) } as never,
    );
  }

  const medium = listing({ id: 'MEDIUM', area: 'Ntinda', lat: 0.34, lon: 32.60 });

  it('reports passedThreshold growing as the floor drops, independent of limit', () => {
    const strict = ranker(90).rankListings([strong, medium, weak], pref, { limit: 1, minScore: 90 });
    const loose = ranker(0).rankListings([strong, medium, weak], pref, { limit: 1, minScore: 0 });
    expect(strict.passedThreshold).toBeLessThan(loose.passedThreshold);
    expect(loose.passedThreshold).toBe(3);
    expect(loose.returned).toBe(1);
  });

  it('returns everything ranked by score when minScore is 0 (within the raised limit)', () => {
    const page = ranker(0).rankListings([weak, strong, medium], pref, { limit: 200, minScore: 0 });
    expect(page.items.map((item) => item.listing.id)).toEqual(['STRONG', 'MEDIUM', 'WEAK']);
    const scores = page.items.map((item) => item.score);
    expect([...scores].sort((a, b) => b - a)).toEqual(scores);
  });

  it('scores no-signal cold-start listings near 50 so thresholds still bite', () => {
    const blankPref: Preference = { listingType: 'rent', currency: 'UGX' };
    const page = ranker(40).rankListings([strong], blankPref, { limit: 10, minScore: 40, allowFallback: true });
    expect(page.items).toHaveLength(1);
    expect(page.items[0].score).toBeGreaterThanOrEqual(50);
    expect(page.items[0].score).toBeLessThan(60);
    const strict = ranker(65).rankListings([strong], blankPref, { limit: 10, minScore: 65, allowFallback: true });
    expect(strict.passedThreshold).toBe(0);
  });

  it('returns an empty page when the engine is disabled', async () => {
    const off = ranker(40, false);
    const page = await off.recommendForUser(pref, {});
    expect(page.items).toHaveLength(0);
    expect(page.returned).toBe(0);
  });
});

describe('floor 0 surfaces the whole platform (small-catalogue regression)', () => {
  function ranker() {
    const settings = { getSettings: jest.fn(async () => ({ weights: {}, minScore: 0, historyLimit: 12, enabled: true, alerts: {} })) };
    const stats = { get: jest.fn(async () => 7000) };
    return new MatchingService(
      { findCandidates: jest.fn(async () => []) } as never,
      stats as never,
      settings as never,
      { buildBehavioralProfile: jest.fn(async () => null) } as never,
      { findOne: jest.fn(async () => null) } as never,
    );
  }

  // A tiny platform: one rent match, one SALE listing, one far away WITHOUT a
  // GPS pin, one grossly over budget. The old pipeline dropped all but the
  // first before the threshold ever ran, so minScore 0 still looked broken.
  const rentals = [
    strong,
    listing({ id: 'SALE', listingType: 'sale', price: 90_000_000 }),
    listing({ id: 'NOPIN', lat: undefined, lon: undefined, area: 'Munyonyo' }),
    listing({ id: 'EXPENSIVE', price: 5_000_000, area: 'Kololo' }),
  ];
  const homePoint: Preference = {
    listingType: 'rent',
    currency: 'UGX',
    budgetMax: 250_000,
    location: { lat: 0.31, lon: 32.58, radiusKm: 3, derived: true },
  };

  it('returns every kind, pinned or not, ordered by score at minScore 0', () => {
    const page = ranker().rankListings(rentals, homePoint, { limit: 200, minScore: 0 });
    const ids = page.items.map((item) => item.listing.id);
    expect(page.passedThreshold).toBe(4);
    expect(ids).toContain('SALE');
    expect(ids).toContain('NOPIN');
    expect(ids).toContain('EXPENSIVE');
    // still ordered by relevance, not shuffled
    const scores = page.items.map((item) => item.score);
    expect([...scores].sort((a, b) => b - a)).toEqual(scores);
    expect(ids[0]).toBe('STRONG');
  });

  it('resumes hiding irrelevant stock as the floor rises', () => {
    const mid = ranker().rankListings(rentals, homePoint, { limit: 200, minScore: 50 });
    expect(mid.passedThreshold).toBeLessThan(4);
    const strict = ranker().rankListings(rentals, homePoint, { limit: 200, minScore: 95 });
    expect(strict.items.map((item) => item.listing.id)).toEqual(['STRONG']);
  });
});

describe('weight aggregation', () => {
  it('a zeroed weight disables the signal symmetrically', () => {
    const parts = { location: 1, price: 0 };
    const withZero = aggregateParts(parts, { price: 0 });
    const locationOnly = aggregateParts({ location: 1 }, {});
    expect(withZero.base).toBeCloseTo(locationOnly.base, 10);
    expect(withZero.totalWeight).toBeCloseTo(0.25, 10);
  });
});
