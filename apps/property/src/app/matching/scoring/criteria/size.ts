import type { Listing, Preference } from '../../domain/types';

export function scoreSize(pref: Preference, listing: Listing): number | null {
  if (pref.minSizeSqm == null || pref.minSizeSqm <= 0) return null;
  if (listing.sizeSqm == null || listing.sizeSqm <= 0) return null;
  if (listing.sizeSqm >= pref.minSizeSqm) return 1;
  return (listing.sizeSqm / pref.minSizeSqm) ** 2;
}
