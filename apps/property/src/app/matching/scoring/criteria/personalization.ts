import type { BehavioralProfile, Listing, Preference } from '../../domain/types';
import { DEFAULT_RADIUS_KM, REACH_MULTIPLIER } from '../constants';
import { haversineKm } from '../geo';
import { normalizeToken } from '../type-similarity';
import { scoreBedrooms } from './bedrooms';
import { scoreBathrooms } from './bathrooms';
import { scoreAmenities } from './amenities';
import { scorePropertyType } from './property-type';
import { scoreSize } from './size';

function profileAsPreference(profile: BehavioralProfile): Preference {
  return {
    listingType: profile.listingType ?? 'rent',
    currency: 'UGX',
    propertyTypes: profile.propertyTypes,
    bedrooms: profile.bedrooms,
    bathrooms: profile.bathrooms,
    minSizeSqm: profile.sizeSqm,
    amenities: profile.amenities,
    location: {
      lat: profile.lat,
      lon: profile.lon,
      radiusKm: DEFAULT_RADIUS_KM,
      areas: profile.areas,
      district: profile.district,
      city: profile.city,
    },
  };
}

function priceScore(listing: Listing, profile: BehavioralProfile): number | null {
  if (profile.price == null || profile.price <= 0 || listing.price <= 0) return null;
  const distance = Math.abs(Math.log(listing.price / profile.price));
  return Math.max(0, Math.exp(-distance));
}

function locationScore(profile: BehavioralProfile, listing: Listing): number | null {
  return scoreLocationForProfile(profile, listing);
}

function scoreLocationForProfile(profile: BehavioralProfile, listing: Listing): number | null {
  const pref = profileAsPreference(profile);
  const loc = pref.location;
  if (!loc || (!loc.areas?.length && !loc.district && !loc.city && (loc.lat == null || loc.lon == null))) {
    return null;
  }

  const radiusKm = DEFAULT_RADIUS_KM;
  let best = 0;
  const hasPoint = loc.lat != null && loc.lon != null;
  const hasListingPoint = listing.lat != null && listing.lon != null;
  let distance: number | null = null;

  if (hasPoint && hasListingPoint) {
    distance = haversineKm(
      loc.lat as number,
      loc.lon as number,
      listing.lat as number,
      listing.lon as number,
    );
    best = distance > REACH_MULTIPLIER * radiusKm ? 0 : Math.exp(-distance / radiusKm);
  }

  const listingArea = normalizeToken(listing.area);
  const areas = (loc.areas ?? []).map(normalizeToken).filter(Boolean);
  if (listingArea && areas.includes(listingArea)) {
    best = Math.max(best, hasPoint && distance != null ? 0.85 + 0.15 * Math.exp(-distance / radiusKm) : 1);
  } else if (normalizeToken(listing.district) === normalizeToken(loc.district) && normalizeToken(loc.district)) {
    best = Math.max(best, 0.55);
  } else if (normalizeToken(listing.city) === normalizeToken(loc.city) && normalizeToken(loc.city)) {
    best = Math.max(best, 0.25);
  }

  return best;
}

export function scorePersonalization(pref: Preference, listing: Listing): number | null {
  const profile = pref.behavioralProfile;
  if (!profile) return null;

  const parts: number[] = [];
  const typed = profileAsPreference(profile);

  const type = scorePropertyType(typed, listing);
  if (type != null) parts.push(type);

  const bedrooms = scoreBedrooms(typed, listing);
  if (bedrooms != null) parts.push(bedrooms);

  const bathrooms = scoreBathrooms(typed, listing);
  if (bathrooms != null) parts.push(bathrooms);

  const size = scoreSize(typed, listing);
  if (size != null) parts.push(size);

  const amenities = scoreAmenities(typed, listing);
  if (amenities != null) parts.push(amenities);

  const location = locationScore(profile, listing);
  if (location != null) parts.push(location);

  const price = priceScore(listing, profile);
  if (price != null) parts.push(price);

  if (parts.length === 0) return null;
  return parts.reduce((sum, item) => sum + item, 0) / parts.length;
}
