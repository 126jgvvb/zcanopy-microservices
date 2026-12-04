import type { Listing, Preference } from '../domain/types';
import { MAX_OVER_BUDGET_RATIO } from './constants';
import { normalizeToken } from './type-similarity';

export function passesHardFilters(listing: Listing, pref: Preference): boolean {
  if (!listing.active) return false;
  if (listing.listingType !== pref.listingType) return false;
  if (normalizeToken(listing.currency) !== normalizeToken(pref.currency)) return false;

  const mustHave = (pref.mustHaveAmenities ?? []).map(normalizeToken).filter(Boolean);
  if (mustHave.length > 0) {
    const have = new Set(listing.amenities.map(normalizeToken));
    if (!mustHave.every((item) => have.has(item))) return false;
  }

  if (pref.budgetMax != null && pref.budgetMax > 0) {
    if (listing.price > pref.budgetMax * (1 + MAX_OVER_BUDGET_RATIO)) return false;
  }

  return true;
}
