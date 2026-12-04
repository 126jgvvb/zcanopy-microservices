import type { Listing, Preference } from '../../domain/types';
import { DEFAULT_RADIUS_KM, REACH_MULTIPLIER } from '../constants';
import { distanceToBoxKm, haversineKm } from '../geo';
import { normalizeToken } from '../type-similarity';

function hasBox(pref: Preference): boolean {
  const box = pref.location?.box;
  return Boolean(
    box &&
      Number.isFinite(box.latMin) &&
      Number.isFinite(box.latMax) &&
      Number.isFinite(box.lonMin) &&
      Number.isFinite(box.lonMax) &&
      box.latMax > box.latMin &&
      box.lonMax > box.lonMin,
  );
}

function hasPoint(pref: Preference): boolean {
  return pref.location?.lat != null && pref.location?.lon != null;
}

function hasNames(pref: Preference): boolean {
  const loc = pref.location;
  if (!loc) return false;
  return Boolean(
    (loc.areas?.some((area) => normalizeToken(area)) ?? false) ||
      normalizeToken(loc.district) ||
      normalizeToken(loc.city),
  );
}

function expDecay(distance: number, radiusKm: number): number {
  if (distance > REACH_MULTIPLIER * radiusKm) return 0;
  return Math.exp(-distance / Math.max(0.0001, radiusKm));
}

export function scoreLocation(pref: Preference, listing: Listing): number | null {
  const loc = pref.location;
  if (!loc) return null;

  const radiusKm =
    Number.isFinite(loc.radiusKm) && loc.radiusKm != null ? Math.max(0.0001, loc.radiusKm) : DEFAULT_RADIUS_KM;
  const listingHasCoords = listing.lat != null && listing.lon != null;

  if (hasBox(pref)) {
    const box = loc.box;
    if (!box) return null;
    if (!listingHasCoords) return 0;

    const lat = listing.lat as number;
    const lon = listing.lon as number;
    const distance = distanceToBoxKm(lat, lon, box);

    if (distance === 0) {
      const centerLat = (box.latMin + box.latMax) / 2;
      const centerLon = (box.lonMin + box.lonMax) / 2;
      const latSpan = Math.max(0.000001, box.latMax - box.latMin);
      const lonSpan = Math.max(0.000001, box.lonMax - box.lonMin);
      const nLat = (lat - centerLat) / (latSpan / 2);
      const nLon = (lon - centerLon) / (lonSpan / 2);
      const f = Math.min(1, Math.hypot(nLat, nLon) / Math.sqrt(2));
      return Math.max(0, 1 - 0.15 * f);
    }

    return 0.85 * expDecay(distance, radiusKm);
  }

  if (!hasPoint(pref) && !hasNames(pref)) return null;

  let best = 0;
  let distance: number | null = null;

  if (hasPoint(pref) && listingHasCoords) {
    distance = haversineKm(
      loc.lat as number,
      loc.lon as number,
      listing.lat as number,
      listing.lon as number,
    );
    best = expDecay(distance, radiusKm);
  }

  const listingArea = normalizeToken(listing.area);
  const wantedAreas = (loc.areas ?? []).map(normalizeToken).filter(Boolean);
  const listingDistrict = normalizeToken(listing.district);
  const wantedDistrict = normalizeToken(loc.district);
  const listingCity = normalizeToken(listing.city);
  const wantedCity = normalizeToken(loc.city);

  if (listingArea && wantedAreas.includes(listingArea)) {
    const areaScore =
      hasPoint(pref) && distance != null
        ? 0.85 + 0.15 * expDecay(distance, radiusKm)
        : 1;
    best = Math.max(best, areaScore);
  } else if (listingDistrict && wantedDistrict === listingDistrict) {
    best = Math.max(best, 0.55);
  } else if (listingCity && wantedCity === listingCity) {
    best = Math.max(best, 0.25);
  }

  return best;
}
