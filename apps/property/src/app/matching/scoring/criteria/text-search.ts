import type { Listing, Preference } from '../../domain/types';
import { normalizeToken } from '../type-similarity';

const STOP_WORDS = new Set([
  'a', 'an', 'and', 'at', 'by', 'for', 'from', 'in', 'is', 'near', 'of', 'on', 'or', 'the', 'to', 'with',
]);

function tokenize(value: string): string[] {
  return value
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .split(' ')
    .map((token) => token.trim())
    .filter((token) => token.length >= 3 && !STOP_WORDS.has(token));
}

function countOccurrences(haystack: string, needle: string): number {
  if (!haystack || !needle) return 0;
  let count = 0;
  let at = haystack.indexOf(needle);
  while (at !== -1) {
    count += 1;
    at = haystack.indexOf(needle, at + needle.length);
  }
  return count;
}

function fieldScore(text: string, tokens: readonly string[]): number {
  if (tokens.length === 0) return 0;
  const lower = normalizeToken(text);
  let matched = 0;
  for (const token of tokens) {
    const occurrences = countOccurrences(lower, token);
    if (occurrences > 0) matched += Math.min(1, 0.55 + occurrences * 0.15);
  }
  return Math.min(1, matched / tokens.length);
}

export function scoreTextSearch(pref: Preference, listing: Listing): number | null {
  const query = normalizeToken(pref.query ?? '');
  if (!query) return null;

  const tokens = tokenize(query);
  if (tokens.length === 0) return null;

  const title = fieldScore(listing.title ?? '', tokens);
  const description = fieldScore(listing.description ?? '', tokens);
  const location = fieldScore(
    [listing.location, listing.area, listing.district, listing.city, listing.propertyType, listing.measurement]
      .filter(Boolean)
      .join(' '),
    tokens,
  );
  const amenityText = fieldScore(listing.amenities.join(' '), tokens);

  return Math.min(
    1,
    title * 0.36 + description * 0.38 + location * 0.18 + amenityText * 0.08,
  );
}
