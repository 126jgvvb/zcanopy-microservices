import type { Listing, Preference } from '../../domain/types';
import { normalizeToken } from '../type-similarity';

export function scoreAmenities(pref: Preference, listing: Listing): number | null {
  const wanted = (pref.amenities ?? []).map(normalizeToken).filter(Boolean);
  if (wanted.length === 0) return null;

  const have = new Set(listing.amenities.map(normalizeToken));
  let matched = 0;
  for (const item of wanted) {
    if (have.has(item)) matched += 1;
  }
  return matched / wanted.length;
}
