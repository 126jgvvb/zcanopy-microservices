import type { Listing, Preference } from '../../domain/types';

export function scoreBedrooms(pref: Preference, listing: Listing): number | null {
  if (pref.bedrooms == null) return null;
  const diff = listing.bedrooms - pref.bedrooms;
  if (diff === 0) return 1;
  if (diff > 0) return Math.max(0.4, 1 - 0.2 * diff);
  return Math.max(0, 1 - 0.5 * Math.abs(diff));
}
