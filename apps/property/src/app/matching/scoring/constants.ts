import type { Weights } from '../domain/types';

export const PROPERTY_TYPES: readonly string[] = [
  'Bungalow',
  'Townhouse',
  'Condominium',
  'Studio',
  'Single Room',
  'Double Room',
  'Self-contained',
  'Shop Unit',
  'Stall',
  'Mall',
  'Plaza',
  'Corporate Tower',
  'Storage',
  'Depot',
  'Plot of Land',
  'Farmland',
  'Acreage',
  'Mailo Land',
  'Hotel',
  'Guest House',
  'Safari Lodge',
  'Lodge',
  'Shops Below, Flats Above',
  'Apartment',
  'House',
  'Villa',
  'Land',
];

export const DEFAULT_WEIGHTS: Weights = {
  location: 0.25,
  price: 0.24,
  bedrooms: 0.15,
  propertyType: 0.09,
  bathrooms: 0.03,
  size: 0.05,
  amenities: 0.08,
  textSearch: 0.06,
  personalization: 0.05,
};

export const DEFAULT_RADIUS_KM = 3;
export const REACH_MULTIPLIER = 3;
export const KM_PER_DEG = 111.2;

export const MAX_OVER_BUDGET_RATIO = 0.25;
export const OVER_BUDGET_DECAY = 6;
export const PRICE_FIT_WEIGHT = 0.75;
export const PRICE_VALUE_WEIGHT = 0.25;
export const IN_BUDGET_SLOPE = 0.12;
export const UNDER_BUDGET_FLOOR = 0.6;

export const DEAL_BREAKER_HEAVY_SHARE = 0.2;
export const DEAL_BREAKER_THRESHOLD = 0.3;

export const DEFAULT_MIN_SCORE = 40;
export const MIN_SAMPLES_FOR_MEDIAN = 5;
export const DEFAULT_HISTORY_LIMIT = 12;

export const TYPE_SIMILARITY: Record<string, number> = {
  'apartment|condo': 0.9,
  'apartment|house': 0.45,
  'apartment|studio': 0.6,
  'house|townhouse': 0.8,
  'house|villa': 0.8,
  'townhouse|villa': 0.7,
  'studio|condo': 0.6,
  'land|house': 0.1,
  'bungalow|townhouse': 0.85,
  'bungalow|condominium': 0.7,
  'bungalow|studio': 0.55,
  'bungalow|single room': 0.45,
  'bungalow|double room': 0.5,
  'bungalow|self-contained': 0.5,
  'townhouse|condominium': 0.75,
  'condominium|studio': 0.65,
  'studio|single room': 0.75,
  'studio|double room': 0.55,
  'single room|double room': 0.85,
  'double room|self-contained': 0.7,
  'self-contained|studio': 0.65,
  'shop unit|stall': 0.85,
  'shop unit|mall': 0.65,
  'mall|plaza': 0.8,
  'plaza|shop unit': 0.7,
  'corporate tower|plaza': 0.5,
  'storage|depot': 0.85,
  'plot of land|farmland': 0.9,
  'farmland|acreage': 0.9,
  'acreage|mailo land': 0.9,
  'mailo land|plot of land': 0.85,
  'hotel|guest house': 0.8,
  'hotel|lodge': 0.8,
  'lodge|safari lodge': 0.85,
  'guest house|lodge': 0.75,
  'shops below, flats above|mall': 0.7,
  'shops below, flats above|plaza': 0.65,
  'shops below, flats above|shop unit': 0.6,
  'apartment|condominium': 0.95,
  'house|bungalow': 0.95,
};
