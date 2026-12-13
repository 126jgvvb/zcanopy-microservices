import type { Listing, Preference } from '../domain/types';
import { normalizeToken } from './type-similarity';

export function passesHardFilters(listing: Listing, pref: Preference): boolean {
  if (!listing.active) return false;
  // listingType only gates when genuinely requested; the engine's 'rent'
  // default exists for scoring and silently hid sale listings otherwise.
  if (pref.requestedListingType && listing.listingType !== pref.listingType) return false;
  if (normalizeToken(listing.currency) !== normalizeToken(pref.currency)) return false;

  const mustHave = (pref.mustHaveAmenities ?? []).map(normalizeToken).filter(Boolean);
  if (mustHave.length > 0) {
    const have = new Set(listing.amenities.map(normalizeToken));
    if (!mustHave.every((item) => have.has(item))) return false;
  }

  // Budget is not a hard filter: scorePrice collapses over-budget listings
  // toward 0, so the admin-configured threshold — not an invisible ±25%
  // cutoff — decides whether they still appear (and at minScore 0 the whole
  // platform is reachable, ordered by relevance).
  return true;
}
