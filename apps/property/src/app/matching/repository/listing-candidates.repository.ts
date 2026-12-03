import type { Listing, Preference } from '../domain/types';

export const LISTING_CANDIDATES = Symbol('LISTING_CANDIDATES');

export interface ListingCandidatesRepository {
  findCandidates(pref: Preference): Promise<Listing[]>;
}
