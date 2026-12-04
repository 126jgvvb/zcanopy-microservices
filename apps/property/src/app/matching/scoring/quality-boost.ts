import type { Listing } from '../domain/types';

export function qualityBoost(listing: Listing, now: Date): number {
  const ageMs = now.getTime() - listing.listedAt.getTime();
  const ageDays = Math.max(0, Math.floor(ageMs / 86_400_000));
  const freshness = Math.max(0, 1 - ageDays / 60);
  const photos = Math.min(8, Math.max(0, listing.photoCount)) / 8;

  return (
    1 +
    0.05 * freshness +
    0.04 * (listing.verified ? 1 : 0) +
    0.03 * photos
  );
}
