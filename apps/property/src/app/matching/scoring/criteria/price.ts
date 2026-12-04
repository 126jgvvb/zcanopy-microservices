import type { Listing, Preference, ScoreContext } from '../../domain/types';
import {
  MAX_OVER_BUDGET_RATIO,
  OVER_BUDGET_DECAY,
  PRICE_FIT_WEIGHT,
  PRICE_VALUE_WEIGHT,
  IN_BUDGET_SLOPE,
  UNDER_BUDGET_FLOOR,
} from '../constants';

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function scorePrice(pref: Preference, listing: Listing, ctx: ScoreContext): number | null {
  const budgetMin =
    pref.budgetMin != null && pref.budgetMin > 0 ? pref.budgetMin : undefined;
  const budgetMax =
    pref.budgetMax != null && pref.budgetMax > 0 ? pref.budgetMax : undefined;

  if (budgetMin == null && budgetMax == null) return null;

  let fit: number;

  if (budgetMax != null && listing.price > budgetMax) {
    const over = (listing.price - budgetMax) / budgetMax;
    fit = over > MAX_OVER_BUDGET_RATIO ? 0 : Math.exp(-OVER_BUDGET_DECAY * over);
  } else if (budgetMin != null && listing.price < budgetMin) {
    const under = (budgetMin - listing.price) / budgetMin;
    fit = Math.max(UNDER_BUDGET_FLOOR, 1 - 0.8 * under);
  } else {
    const pos =
      budgetMin != null && budgetMax != null && budgetMax > budgetMin
        ? (listing.price - budgetMin) / (budgetMax - budgetMin)
        : 0.5;
    fit = 1 - IN_BUDGET_SLOPE * pos;
  }

  if (fit === 0) return 0;

  const typical = ctx.typicalPricePerSqm;
  const hasValue =
    listing.sizeSqm != null && listing.sizeSqm > 0 && typical != null && typical > 0;

  if (!hasValue) return fit;

  const ratio = (listing.price / (listing.sizeSqm as number)) / (typical as number);
  const value = ratio >= 1.8 ? 0.2 : clamp(1 - 0.75 * (ratio - 0.8), 0.2, 1);
  return PRICE_FIT_WEIGHT * fit + PRICE_VALUE_WEIGHT * value;
}
