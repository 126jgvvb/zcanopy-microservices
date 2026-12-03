import type { Listing, Preference, Reason, ScoreContext } from '../domain/types';
import { distanceToBoxKm } from './geo';

function money(value: number): string {
  const rounded = Math.round(value);
  return rounded.toLocaleString('en-US');
}

function areaLabel(listing: Listing): string {
  return listing.area || listing.district || listing.city || listing.location || 'this area';
}

function locationMode(listing: Listing, pref: Preference): 'box' | 'point' | 'none' {
  const loc = pref.location;
  if (!loc) return 'none';
  const box = loc.box;
  if (box && Number.isFinite(box.latMin) && Number.isFinite(box.latMax) && Number.isFinite(box.lonMin) && Number.isFinite(box.lonMax)) {
    return 'box';
  }
  if (loc.lat != null && loc.lon != null) return 'point';
  if ((loc.areas?.length ?? 0) > 0 || loc.district || loc.city) return 'point';
  return 'none';
}

function boxDistance(listing: Listing, pref: Preference): number | null {
  const box = pref.location?.box;
  if (!box || listing.lat == null || listing.lon == null) return null;
  return distanceToBoxKm(listing.lat, listing.lon, box);
}

export function buildReasons(
  listing: Listing,
  pref: Preference,
  parts: Record<string, number>,
  ctx: ScoreContext,
): Reason[] {
  const reasons: Reason[] = [];

  if (parts.price != null) {
    const min = pref.budgetMin != null && pref.budgetMin > 0 ? pref.budgetMin : undefined;
    const max = pref.budgetMax != null && pref.budgetMax > 0 ? pref.budgetMax : undefined;

    if (max != null && listing.price > max) {
      reasons.push({
        code: 'PRICE_OVER_BUDGET',
        tone: 'warn',
        text: `Above budget by UGX ${money(listing.price - max)}`,
      });
    } else if (min != null && listing.price < min) {
      reasons.push({ code: 'PRICE_UNDER_BUDGET', tone: 'warn', text: 'Below your budget range' });
    } else {
      reasons.push({ code: 'PRICE_IN_BUDGET', tone: 'good', text: 'Within your budget' });
    }

    const typical = ctx.typicalPricePerSqm;
    if (listing.sizeSqm != null && listing.sizeSqm > 0 && typical != null && typical > 0) {
      const ratio = (listing.price / listing.sizeSqm) / typical;
      const pct = Math.round(Math.abs(1 - ratio) * 100);
      if (ratio <= 0.95) {
        reasons.push({
          code: 'PRICE_VALUE_GOOD',
          tone: 'good',
          text: `${pct}% cheaper per m2 than the typical ${listing.propertyType || 'property'}`,
        });
      } else if (ratio >= 1.05) {
        reasons.push({
          code: 'PRICE_VALUE_POOR',
          tone: 'warn',
          text: `${pct}% pricier per m2 than the typical ${listing.propertyType || 'property'}`,
        });
      }
    }
  }

  if (parts.location != null) {
    const locationScore = parts.location;
    const mode = locationMode(listing, pref);
    const area = areaLabel(listing);
    if (mode === 'box') {
      const distance = boxDistance(listing, pref) ?? 0;
      if (distance === 0) {
        reasons.push({
          code: 'LOCATION_INSIDE_BOX',
          tone: 'good',
          text: `Inside your coordinate range (${area})`,
        });
      } else {
        reasons.push({
          code: 'LOCATION_OUTSIDE_BOX',
          tone: locationScore > 0.4 ? 'good' : 'warn',
          text: `Outside your range (${area})`,
        });
      }
    } else if (locationScore >= 0.8) {
      reasons.push({ code: 'LOCATION_GREAT', tone: 'good', text: `Great location: ${area}` });
    } else if (locationScore >= 0.4) {
      reasons.push({ code: 'LOCATION_NEARBY', tone: 'good', text: `Nearby: ${area}` });
    } else if (locationScore > 0) {
      reasons.push({ code: 'LOCATION_FAR', tone: 'warn', text: `Far from your area (${area})` });
    }
  }

  if (parts.bedrooms != null && pref.bedrooms != null) {
    const diff = listing.bedrooms - pref.bedrooms;
    if (diff === 0) {
      reasons.push({
        code: 'BEDROOMS_EXACT',
        tone: 'good',
        text: `${listing.bedrooms} bedrooms, as requested`,
      });
    } else {
      reasons.push({
        code: 'BEDROOMS_DIFF',
        tone: 'warn',
        text: `${listing.bedrooms} bedrooms (wanted ${pref.bedrooms})`,
      });
    }
  }

  if (parts.propertyType != null && parts.propertyType < 1) {
    reasons.push({
      code: 'TYPE_DIFFERENT',
      tone: 'warn',
      text: `Different type (${listing.propertyType || 'unknown'})`,
    });
  }

  if (parts.amenities != null && (pref.amenities?.length ?? 0) > 0) {
    const wanted = pref.amenities as readonly string[];
    const have = new Set(listing.amenities);
    const matched = wanted.filter((item) => have.has(item)).length;
    reasons.push({
      code: 'AMENITIES_MATCH',
      tone: matched === wanted.length ? 'good' : 'warn',
      text: `${matched}/${wanted.length} wanted amenities`,
    });
  }

  if (parts.textSearch != null) {
    const score = parts.textSearch;
    reasons.push({
      code: score >= 0.65 ? 'TEXT_MATCH' : 'TEXT_PARTIAL',
      tone: score >= 0.65 ? 'good' : 'warn',
      text: score >= 0.65 ? 'Matches your search terms' : 'Partial match for your search terms',
    });
  }

  if (parts.personalization != null) {
    const score = parts.personalization;
    reasons.push({
      code: score >= 0.65 ? 'PERSONALIZED_MATCH' : 'PERSONALIZED_PARTIAL',
      tone: score >= 0.65 ? 'good' : 'warn',
      text: score >= 0.65 ? 'Matches your recent browsing' : 'Partly matches your recent browsing',
    });
  }

  return reasons;
}
