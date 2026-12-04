import type { Listing, Preference } from '../../domain/types';

export function scoreBathrooms(pref: Preference, listing: Listing): number | null {
  if (pref.bathrooms == null) return null;
  if (listing.bathrooms >= pref.bathrooms) return 1;
  return Math.max(0, 1 - 0.4 * (pref.bathrooms - listing.bathrooms));
}
