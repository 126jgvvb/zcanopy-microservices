import type { Listing, Preference, ScoredListing } from '../domain/types';
import { KM_PER_DEG } from '../scoring/constants';
import { passesHardFilters } from '../scoring/hard-filters';
import { qualityBoost } from '../scoring/quality-boost';
import { aggregateParts, sortMatches, scoreListing } from '../scoring/score-listing';
import { scoreBedrooms } from '../scoring/criteria/bedrooms';
import { scoreLocation } from '../scoring/criteria/location';
import { scorePrice } from '../scoring/criteria/price';
import { typeSimilarity } from '../scoring/type-similarity';
import { medianNumber, selectTypicalPrice } from '../stats/market-stats.service';

const now = new Date('2026-01-01T00:00:00.000Z');

function listing(overrides: Partial<Listing> = {}): Listing {
  return {
    id: 'L1',
    listingType: 'rent',
    propertyType: 'apartment',
    price: 900,
    currency: 'USD',
    bedrooms: 2,
    bathrooms: 1,
    sizeSqm: 100,
    lat: 0,
    lon: 0,
    area: 'Kololo',
    district: 'Central',
    city: 'Kampala',
    amenities: [],
    verified: false,
    photoCount: 8,
    listedAt: new Date('2025-11-02T00:00:00.000Z'),
    active: true,
    ...overrides,
  };
}

function pref(overrides: Partial<Preference> = {}): Preference {
  return {
    listingType: 'rent',
    currency: 'USD',
    ...overrides,
  };
}

describe('bedroom criterion', () => {
  it('uses the exact bedroom formula', () => {
    const p = pref({ bedrooms: 2 });
    expect(scoreBedrooms(p, listing({ bedrooms: 2 }))).toBeCloseTo(1, 3);
    expect(scoreBedrooms(p, listing({ bedrooms: 3 }))).toBeCloseTo(0.8, 3);
    expect(scoreBedrooms(p, listing({ bedrooms: 4 }))).toBeCloseTo(0.6, 3);
    expect(scoreBedrooms(p, listing({ bedrooms: 7 }))).toBeCloseTo(0.4, 3);
    expect(scoreBedrooms(p, listing({ bedrooms: 1 }))).toBeCloseTo(0.5, 3);
    expect(scoreBedrooms(p, listing({ bedrooms: 0 }))).toBeCloseTo(0, 3);
  });
});

describe('price criterion', () => {
  const p = pref({ budgetMin: 700, budgetMax: 1000 });

  it('combines fit and a ratio 1.0 value component', () => {
    expect(scorePrice(p, listing({ price: 900 }), { now, typicalPricePerSqm: 9 })).toBeCloseTo(0.9025, 3);
    expect(scorePrice(p, listing({ price: 700 }), { now, typicalPricePerSqm: 7 })).toBeCloseTo(0.9625, 3);
    expect(scorePrice(p, listing({ price: 1000 }), { now, typicalPricePerSqm: 10 })).toBeCloseTo(0.8725, 3);
    expect(scorePrice(p, listing({ price: 1100 }), { now, typicalPricePerSqm: 11 })).toBeCloseTo(0.6241, 3);
  });

  it('zeroes listings more than 25% over budget', () => {
    expect(scorePrice(p, listing({ price: 1300 }), { now, typicalPricePerSqm: 13 })).toBeCloseTo(0, 3);
  });

  it('handles under budget and missing typical prices', () => {
    expect(scorePrice(p, listing({ price: 600 }), { now, typicalPricePerSqm: 6 })).toBeCloseTo(0.8768, 3);
    expect(scorePrice(p, listing({ price: 900 }), { now, typicalPricePerSqm: null })).toBeCloseTo(0.92, 3);
  });

  it('clamps value for extreme ratios', () => {
    expect(scorePrice(p, listing({ price: 900 }), { now, typicalPricePerSqm: 11.25 })).toBeCloseTo(0.94, 3);
    expect(scorePrice(p, listing({ price: 900 }), { now, typicalPricePerSqm: 5 })).toBeCloseTo(0.74, 3);
  });
});

describe('location criterion', () => {
  it('scores point radius', () => {
    const p = pref({ location: { lat: 0, lon: 0, radiusKm: 3 } });
    expect(scoreLocation(p, listing({ lat: 0, lon: 0 }))).toBeCloseTo(1, 3);
    expect(scoreLocation(p, listing({ lat: 0, lon: 3 / KM_PER_DEG }))).toBeCloseTo(0.3679, 3);
    expect(scoreLocation(p, listing({ lat: 0, lon: 10 / KM_PER_DEG }))).toBeCloseTo(0, 3);
  });

  it('scores name matches', () => {
    const areaAtZero = pref({ location: { lat: 0, lon: 0, radiusKm: 3, areas: ['kololo'] } });
    const areaAtThree = pref({
      location: { lat: 0, lon: 0, radiusKm: 3, areas: ['kololo'] },
    });
    expect(scoreLocation(areaAtZero, listing({ lat: 0, lon: 0, area: 'Kololo' }))).toBeCloseTo(1, 3);
    expect(scoreLocation(areaAtThree, listing({ lat: 0, lon: 3 / KM_PER_DEG, area: 'Kololo' }))).toBeCloseTo(0.9052, 3);
    expect(scoreLocation(pref({ location: { district: 'Central' } }), listing({ district: 'central' }))).toBeCloseTo(0.55, 3);
    expect(scoreLocation(pref({ location: { city: 'Kampala' } }), listing({ city: 'kampala' }))).toBeCloseTo(0.25, 3);
  });

  it('scores box mode', () => {
    const box = { latMin: 0.31, latMax: 0.34, lonMin: 32.57, lonMax: 32.6 };
    const p = pref({ location: { box, radiusKm: 3 } });
    expect(scoreLocation(p, listing({ lat: 0.325, lon: 32.585 }))).toBeCloseTo(1, 3);
    expect(scoreLocation(p, listing({ lat: 0.34, lon: 32.6 }))).toBeCloseTo(0.85, 3);
    expect(scoreLocation(p, listing({ lat: 0.34 + 1 / KM_PER_DEG, lon: 32.585 }))).toBeCloseTo(0.609, 3);
    expect(scoreLocation(p, listing({ lat: 0.34 + 10 / KM_PER_DEG, lon: 32.585 }))).toBeCloseTo(0, 3);
    expect(scoreLocation(p, listing({ lat: null, lon: null }))).toBeCloseTo(0, 3);
  });
});

describe('property type criterion', () => {
  it('is symmetric and uses the similarity table', () => {
    expect(typeSimilarity('apartment', 'apartment')).toBe(1);
    expect(typeSimilarity('apartment', 'condo')).toBeCloseTo(0.9, 3);
    expect(typeSimilarity('apartment', 'house')).toBeCloseTo(0.45, 3);
    expect(typeSimilarity('house', 'apartment')).toBeCloseTo(0.45, 3);
    expect(typeSimilarity('apartment', 'land')).toBe(0);
  });
});

describe('aggregation and ranking', () => {
  it('renormalizes scored criteria', () => {
    expect(aggregateParts({ bedrooms: 0.8 }).base).toBeCloseTo(0.8, 3);
  });

  it('applies the deal breaker multiplier', () => {
    const result = aggregateParts({ location: 0.1, bedrooms: 1 }, { location: 0.28, bedrooms: 0.72 });
    const normalBase = 0.1 * 0.28 + 1 * 0.72;
    expect(result.dealBreakerApplied).toBe(true);
    expect(result.base).toBeCloseTo(normalBase * 0.64, 3);
  });

  it('computes quality boost', () => {
    expect(qualityBoost(listing({ listedAt: now, verified: true, photoCount: 8 }), now)).toBeCloseTo(1.12, 3);
    expect(qualityBoost(listing({ listedAt: new Date(now.getTime() - 60 * 86_400_000), photoCount: 0 }), now)).toBeCloseTo(1, 3);
  });

  it('never exceeds 100', () => {
    const match = scoreListing(
      listing({ listedAt: now, verified: true, photoCount: 8, bedrooms: 2 }),
      pref({ bedrooms: 2 }),
      { now },
    );
    expect(match?.score).toBe(100);
  });

  it('sorts equal scores by boost, newest, then id', () => {
    const first: ScoredListing = {
      listing: listing({ id: 'A', listedAt: new Date('2026-01-01T00:00:00Z'), photoCount: 8 }),
      score: 90,
      breakdown: {},
      reasons: [],
      qualityBoost: 1.1,
    };
    const second: ScoredListing = {
      listing: listing({ id: 'B', listedAt: new Date('2025-12-31T00:00:00Z') }),
      score: 90,
      breakdown: {},
      reasons: [],
      qualityBoost: 1.05,
    };
    const third: ScoredListing = {
      listing: listing({ id: 'C', listedAt: new Date('2026-01-01T00:00:00Z'), photoCount: 8 }),
      score: 90,
      breakdown: {},
      reasons: [],
      qualityBoost: 1.1,
    };
    expect(sortMatches([second, third, first]).map((item) => item.listing.id)).toEqual(['A', 'C', 'B']);
  });
});

describe('hard filters', () => {
  const p = pref({ budgetMax: 1000, mustHaveAmenities: ['security'], requestedListingType: true });

  it('excludes wrong kind when explicitly requested, wrong currency, missing must-have amenities, inactive', () => {
    expect(passesHardFilters(listing({ listingType: 'sale' }), p)).toBe(false);
    expect(passesHardFilters(listing({ currency: 'EUR' }), p)).toBe(false);
    expect(passesHardFilters(listing({ amenities: [] }), p)).toBe(false);
    expect(passesHardFilters(listing({ amenities: ['security'] }), p)).toBe(true);
    expect(passesHardFilters(listing({ active: false, amenities: ['security'] }), p)).toBe(false);
  });

  it('no longer hard-excludes over-budget listings (score + threshold handle them)', () => {
    // Previously anything above budgetMax * 1.25 was dropped here, silently
    // hiding stock the admin expected a low minScore to surface.
    expect(passesHardFilters(listing({ amenities: ['security'], price: 5_000 }), p)).toBe(true);
  });

  it('lets sale listings through when the caller did not request a kind', () => {
    const anyKind = pref({ mustHaveAmenities: ['security'] });
    expect(passesHardFilters(listing({ listingType: 'sale', amenities: ['security'] }), anyKind)).toBe(true);
  });
});

describe('market stats', () => {
  it('returns median and falls back to the broader key', () => {
    expect(medianNumber([1, 2, 3, 4])).toBe(2.5);
    expect(medianNumber([])).toBeNull();
    expect(selectTypicalPrice(new Map(), new Map(), 'rent', 'apartment', 'USD', 'Kampala')).toBeNull();
    expect(
      selectTypicalPrice(
        new Map([['rent|apartment|usd|kampala', null]]),
        new Map([['rent|apartment|usd|*', 12]]),
        'rent',
        'apartment',
        'USD',
        'Kampala',
      ),
    ).toBe(12);
  });
});
