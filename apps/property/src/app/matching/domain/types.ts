export type ListingType = 'rent' | 'sale';
export type PropertyType = string;
export type CriterionKey =
  | 'location'
  | 'price'
  | 'bedrooms'
  | 'propertyType'
  | 'bathrooms'
  | 'size'
  | 'amenities'
  | 'textSearch'
  | 'personalization';

export interface Listing {
  id: string;
  listingType: ListingType;
  propertyType: PropertyType;
  price: number;
  currency: string;
  bedrooms: number;
  bathrooms: number;
  sizeSqm?: number | null;
  lat?: number | null;
  lon?: number | null;
  area?: string;
  district?: string;
  city?: string;
  location?: string;
  amenities: readonly string[];
  verified: boolean;
  photoCount: number;
  listedAt: Date;
  active: boolean;
  title?: string;
  description?: string;
  measurement?: string | null;
  videoCount?: number;
}

export interface BoundingBox {
  latMin: number;
  latMax: number;
  lonMin: number;
  lonMax: number;
}

export interface LocationPreference {
  lat?: number;
  lon?: number;
  radiusKm?: number;
  areas?: readonly string[];
  district?: string;
  city?: string;
  box?: BoundingBox;
  // True only when the caller (or their active search filters) explicitly set
  // a radius. A bare device point must nudge ranking, never prune the pool.
  explicitRadius?: boolean;
  // True when this location was inferred from behavioral history or a
  // template rather than chosen by the caller. Inferred locations are
  // scoring inputs only and must not hard-filter candidates.
  derived?: boolean;
}

export interface Weights {
  location: number;
  price: number;
  bedrooms: number;
  propertyType: number;
  bathrooms: number;
  size: number;
  amenities: number;
  textSearch?: number;
  personalization?: number;
}

export interface BehavioralProfile {
  propertyTypes?: readonly PropertyType[];
  listingType?: ListingType;
  bedrooms?: number;
  bathrooms?: number;
  price?: number;
  sizeSqm?: number;
  lat?: number;
  lon?: number;
  areas?: readonly string[];
  district?: string;
  city?: string;
  amenities?: readonly string[];
  query?: string;
}

export interface Preference {
  listingType: ListingType;
  requestedListingType?: boolean;
  currency: string;
  propertyTypes?: readonly PropertyType[];
  budgetMin?: number;
  budgetMax?: number;
  bedrooms?: number;
  bathrooms?: number;
  minSizeSqm?: number;
  location?: LocationPreference;
  amenities?: readonly string[];
  mustHaveAmenities?: readonly string[];
  weights?: Partial<Weights>;
  query?: string;
  behavioralProfile?: BehavioralProfile | null;
  excludeIds?: readonly string[];
  candidatePropertyTypes?: readonly PropertyType[];
  candidateMinPrice?: number;
  candidateMaxPrice?: number;
  candidateLocationText?: string;
  candidateBrokerBrandName?: string;
  candidateBrokerCode?: string;
  requireVideoTour?: boolean;
  deviceId?: string | null;
  customerId?: string | null;
}

export interface ScoreContext {
  now: Date;
  typicalPricePerSqm?: number | null;
}

export interface Reason {
  code: string;
  tone: 'good' | 'warn';
  text: string;
}

export interface Match {
  listing: Listing;
  score: number;
  breakdown: Partial<Record<keyof Weights, number>>;
  reasons: Reason[];
}

export interface ScoredListing extends Match {
  qualityBoost: number;
}

export interface RecommendationOptions {
  minScore?: number;
  limit?: number;
  offset?: number;
  now?: Date;
}

export interface MatchPage {
  items: Match[];
  candidates: number;
  passedHardFilters: number;
  // How many listings cleared the minScore threshold (before limit/offset).
  // Lets callers/admins confirm that lowering the threshold actually admits
  // more listings even when the returned page is capped.
  passedThreshold: number;
  returned: number;
  minScore: number;
}
