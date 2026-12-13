import type { Listing, Preference, ScoreContext, ScoredListing, Weights } from '../domain/types';
import { DEAL_BREAKER_HEAVY_SHARE, DEAL_BREAKER_THRESHOLD, DEFAULT_WEIGHTS } from './constants';
import { buildReasons } from './explain';
import { qualityBoost } from './quality-boost';
import { scoreAmenities } from './criteria/amenities';
import { scoreBathrooms } from './criteria/bathrooms';
import { scoreBedrooms } from './criteria/bedrooms';
import { scoreLocation } from './criteria/location';
import { scorePersonalization } from './criteria/personalization';
import { scorePrice } from './criteria/price';
import { scorePropertyType } from './criteria/property-type';
import { scoreSize } from './criteria/size';
import { scoreTextSearch } from './criteria/text-search';

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

export interface AggregateResult {
  base: number;
  totalWeight: number;
  worstHeavy: number;
  dealBreakerApplied: boolean;
}

export function aggregateParts(parts: Record<string, number>, overrides: Partial<Weights> = {}): AggregateResult {
  const keys = Object.keys(parts);
  const requested = { ...DEFAULT_WEIGHTS, ...overrides };
  // One weight per criterion, used consistently in the numerator, the
  // denominator and the deal-breaker share. An explicit 0 disables the signal
  // entirely — previously a 0 weight still entered the numerator via the
  // default table while being excluded from totalWeight, mis-normalizing base.
  const weightFor = (key: string): number => {
    const value = (requested as unknown as Record<string, unknown>)[key];
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return 0;
    return value;
  };

  const weights = new Map(keys.map((key) => [key, weightFor(key)]));
  let totalWeight = keys.reduce((sum, key) => sum + (weights.get(key) as number), 0);

  // A fully zeroed weight table would make every listing score 0; fall back to
  // the defaults for the present signals so ranking keeps working.
  if (!Number.isFinite(totalWeight) || totalWeight <= 0) {
    const fallback = DEFAULT_WEIGHTS as unknown as Record<string, unknown>;
    weights.clear();
    for (const key of keys) {
      const value = fallback[key];
      const weight = typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
      weights.set(key, weight);
    }
    totalWeight = keys.reduce((sum, key) => sum + (weights.get(key) as number), 0);
  }

  if (totalWeight <= 0) {
    return { base: 0, totalWeight: 0, worstHeavy: 1, dealBreakerApplied: false };
  }

  let base = 0;
  for (const key of keys) {
    const weight = weights.get(key) as number;
    if (weight > 0) base += parts[key] * weight;
  }
  base = base / totalWeight;

  const heavyKeys = keys.filter(
    (key) => ((weights.get(key) as number) / totalWeight) >= DEAL_BREAKER_HEAVY_SHARE,
  );

  const worstHeavy = heavyKeys.length === 0 ? 1 : Math.min(...heavyKeys.map((key) => parts[key]));
  const dealBreakerApplied = worstHeavy < DEAL_BREAKER_THRESHOLD;
  if (dealBreakerApplied) base = base * (0.6 + 0.4 * worstHeavy);
  return { base, totalWeight, worstHeavy, dealBreakerApplied };
}

export function scoreListing(listing: Listing, pref: Preference, ctx: ScoreContext): ScoredListing | null {
  const parts: Record<string, number> = {};
  const location = scoreLocation(pref, listing);
  if (location != null) parts.location = location;

  const price = scorePrice(pref, listing, ctx);
  if (price != null) parts.price = price;

  const bedrooms = scoreBedrooms(pref, listing);
  if (bedrooms != null) parts.bedrooms = bedrooms;

  const propertyType = scorePropertyType(pref, listing);
  if (propertyType != null) parts.propertyType = propertyType;

  const bathrooms = scoreBathrooms(pref, listing);
  if (bathrooms != null) parts.bathrooms = bathrooms;

  const size = scoreSize(pref, listing);
  if (size != null) parts.size = size;

  const amenities = scoreAmenities(pref, listing);
  if (amenities != null) parts.amenities = amenities;

  const textSearch = scoreTextSearch(pref, listing);
  if (textSearch != null) parts.textSearch = textSearch;

  const personalization = scorePersonalization(pref, listing);
  if (personalization != null) parts.personalization = personalization;

  const keys = Object.keys(parts);
  if (keys.length === 0) return null;

  const aggregate = aggregateParts(parts, pref.weights ?? {});
  if (aggregate.totalWeight <= 0) return null;
  const base = aggregate.base;

  const boost = qualityBoost(listing, ctx.now);
  const score = Math.min(100, base * boost * 100);
  const rounded = round1(score);

  return {
    listing,
    score: rounded,
    breakdown: parts as ScoredListing['breakdown'],
    reasons: buildReasons(listing, pref, parts, ctx),
    qualityBoost: boost,
  };
}

export function sortMatches(matches: ScoredListing[]): ScoredListing[] {
  return [...matches].sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (b.qualityBoost !== a.qualityBoost) return b.qualityBoost - a.qualityBoost;
    const listed = b.listing.listedAt.getTime() - a.listing.listedAt.getTime();
    if (listed !== 0) return listed;
    return a.listing.id.localeCompare(b.listing.id);
  });
}
