import type { Listing, Preference } from '../../domain/types';
import { typeSimilarity } from '../type-similarity';

export function scorePropertyType(pref: Preference, listing: Listing): number | null {
  const wanted = pref.propertyTypes ?? [];
  if (wanted.length === 0) return null;

  let best = 0;
  for (const item of wanted) {
    best = Math.max(best, typeSimilarity(item, listing.propertyType));
  }
  return best;
}
