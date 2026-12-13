import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { ActivityService } from '../activity/activity.service';
import { PropertyEntity } from '../entity/property.entity';
import { RecommendationProfileEntity } from './entity/recommendation-profile.entity';
import { DeviceIdentityEntity } from '../activity/entity/device-identity.entity';
import { toListing } from './listing-adapter';
import { LISTING_CANDIDATES, type ListingCandidatesRepository } from './repository/listing-candidates.repository';
import { MarketStatsService, medianNumber } from './stats/market-stats.service';
import { RecommendationSettingsService } from './settings.service';
import {
  DEFAULT_MIN_SCORE,
  DEFAULT_RADIUS_KM,
} from './scoring/constants';
import { passesHardFilters } from './scoring/hard-filters';
import { qualityBoost } from './scoring/quality-boost';
import { scoreListing, sortMatches } from './scoring/score-listing';
import type {
  BehavioralProfile,
  Listing,
  MatchPage,
  Preference,
  ScoreContext,
  ScoredListing,
  RecommendationOptions,
} from './domain/types';

interface TemplatePayload {
  listingType?: 'rent' | 'sale';
  propertyTypes?: readonly string[];
  budgetMin?: number;
  budgetMax?: number;
  bedrooms?: number;
  bathrooms?: number;
  minSizeSqm?: number;
  areas?: readonly string[];
  district?: string;
  city?: string;
  lat?: number;
  lon?: number;
  radiusKm?: number;
  amenities?: readonly string[];
  mustHaveAmenities?: readonly string[];
  query?: string;
}

export interface MatchEntityResult {
  entity: PropertyEntity;
  listing: Listing;
  score: number;
  breakdown: ScoredListing['breakdown'];
  reasons: ScoredListing['reasons'];
}

export interface RecommendForUserOptions extends RecommendationOptions {
  deviceId?: string | null;
  customerId?: string | null;
  templateKey?: string | null;
  personalize?: boolean;
}

function stringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const clean = value.map((item) => String(item ?? '').trim()).filter(Boolean);
  return clean.length ? clean : undefined;
}

function numberOrNull(value: unknown): number | undefined {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function parseTemplatePayload(raw: string | null | undefined): TemplatePayload {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const listingKind = String(parsed.listingType ?? parsed.listingKind ?? '').trim().toLowerCase();
    return {
      listingType: listingKind === 'sale' ? 'sale' : listingKind === 'rent' ? 'rent' : undefined,
      propertyTypes: stringArray(parsed.propertyTypes ?? parsed.propertyTypes),
      budgetMin: numberOrNull(parsed.budgetMin ?? parsed.minPrice),
      budgetMax: numberOrNull(parsed.budgetMax ?? parsed.maxPrice),
      bedrooms: numberOrNull(parsed.bedrooms),
      bathrooms: numberOrNull(parsed.bathrooms),
      minSizeSqm: numberOrNull(parsed.minSizeSqm ?? parsed.sizeSqm),
      areas: stringArray(parsed.areas ?? parsed.subCounties),
      district: typeof parsed.district === 'string' ? parsed.district : undefined,
      city: typeof parsed.city === 'string' ? parsed.city : undefined,
      lat: numberOrNull(parsed.lat),
      lon: numberOrNull(parsed.lon ?? parsed.lng),
      radiusKm: numberOrNull(parsed.radiusKm),
      amenities: stringArray(parsed.amenities),
      mustHaveAmenities: stringArray(parsed.mustHaveAmenities),
      query: typeof parsed.query === 'string' ? parsed.query : undefined,
    };
  } catch {
    return {};
  }
}

function mergeNumbers(a: number | undefined, b: number | undefined, request: number | undefined): number | undefined {
  return request ?? a ?? b;
}

function mergeArrays<T>(request: readonly T[] | undefined, first: readonly T[] | undefined, second: readonly T[] | undefined): readonly T[] | undefined {
  if (request && request.length) return request;
  if (first && first.length) return first;
  return second && second.length ? second : undefined;
}

function profilePriceBounds(profile: BehavioralProfile | null): { budgetMin?: number; budgetMax?: number } {
  if (!profile?.price || profile.price <= 0) return {};
  return { budgetMin: profile.price * 0.8, budgetMax: profile.price * 1.2 };
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

@Injectable()
export class MatchingService {
  constructor(
    @Inject(LISTING_CANDIDATES)
    private readonly candidates: ListingCandidatesRepository,
    private readonly stats: MarketStatsService,
    private readonly settings: RecommendationSettingsService,
    private readonly activity: ActivityService,
    @InjectRepository(PropertyEntity)
    private readonly propertyRepo: Repository<PropertyEntity>,
  ) {}

  /**
   * The admin-configured floor, unless a caller passed one explicitly.
   *
   * Every ranking entry point resolves through here so the dashboard's
   * "Minimum accepted score" is the single source of truth. Hardcoded fallbacks
   * elsewhere meant a caller could quietly outrank the setting — the mobile app
   * sending minScore 40 on every request is exactly that case.
   */
  private async resolveMinScore(explicit?: number | null): Promise<number> {
    // `null`/empty string must NOT read as 0 — proto3 collapses an unset
    // threshold to those, and treating them as an explicit 0 silently disabled
    // the admin-configured floor.
    if (explicit != null && explicit !== '' && Number.isFinite(Number(explicit))) {
      return Number(explicit);
    }
    const settings = await this.settings.getSettings();
    return settings.minScore ?? DEFAULT_MIN_SCORE;
  }

  /**
   * The admin "engine enabled" switch. When off, personalized ranking is
   * bypassed and callers fall back to their direct (newest-first) queries, so
   * turning recommendations off actually turns them off.
   */
  async isEnabled(): Promise<boolean> {
    const settings = await this.settings.getSettings();
    return settings.enabled !== false;
  }

  async recommendForUser(pref: Preference, opts: RecommendForUserOptions = {}): Promise<MatchPage> {
    const settings = await this.settings.getSettings();
    if (settings.enabled === false) {
      return this.rankListings([], pref, { ...opts, limit: 0, minScore: opts.minScore ?? settings.minScore ?? DEFAULT_MIN_SCORE });
    }
    const enriched = await this.enrichPreference(pref, opts, settings.historyLimit, settings.weights);
    const candidates = await this.candidates.findCandidates(enriched.pref);
    return this.rankListings(candidates, enriched.pref, {
      ...opts,
      allowFallback: true,
      minScore: opts.minScore ?? settings.minScore ?? DEFAULT_MIN_SCORE,
    });
  }

  async recommendEntities(pref: Preference, opts: RecommendForUserOptions = {}): Promise<{
    results: MatchEntityResult[];
    page: MatchPage;
  }> {
    const settings = await this.settings.getSettings();
    if (settings.enabled === false) {
      return {
        results: [],
        page: this.rankListings([], pref, { ...opts, limit: 0, minScore: settings.minScore ?? DEFAULT_MIN_SCORE }),
      };
    }
    const enriched = await this.enrichPreference(pref, opts, settings.historyLimit, settings.weights);
    const candidates = await this.candidates.findCandidates(enriched.pref);
    const byId = new Map(candidates.map((listing) => [listing.id, listing]));
    const page = this.rankListings(candidates, enriched.pref, {
      ...opts,
      allowFallback: true,
      minScore: opts.minScore ?? settings.minScore ?? DEFAULT_MIN_SCORE,
    });
    const ids = page.items.map((item) => item.listing.id);
    const rows = ids.length ? await this.propertyRepo.find({ where: { id: In(ids) } }) : [];
    const byEntityId = new Map(rows.map((row) => [row.id, row]));

    return {
      results: page.items.flatMap((item) => {
        const entity = byEntityId.get(item.listing.id);
        if (!entity) return [];
        const listing = byId.get(item.listing.id) ?? toListing(entity);
        return [{ entity, listing, score: item.score, breakdown: item.breakdown, reasons: item.reasons }];
      }),
      page,
    };
  }

  /**
   * Scores the whole candidate pool for a preference with no threshold and no
   * pagination, so callers can inspect the score *distribution*. Used by the
   * demand-gap audit job — deliberately kept out of the request path because it
   * touches every candidate, not just the returned page.
   */
  async auditPreference(
    pref: Preference,
    opts: { sampleLimit?: number; now?: Date } = {},
  ): Promise<{
    candidates: number;
    passedHardFilters: number;
    scored: number;
    scores: number[];
    best: number;
    median: number;
    sample: Array<{ listingId: string; score: number }>;
  }> {
    const settings = await this.settings.getSettings();
    const enriched = await this.enrichPreference(pref, { personalize: false }, settings.historyLimit, settings.weights);
    const candidates = await this.candidates.findCandidates(enriched.pref);
    const now = opts.now ?? new Date();
    const passed = candidates.filter((listing) => passesHardFilters(listing, enriched.pref));

    const scored: ScoredListing[] = [];
    for (const listing of passed) {
      const typical = await this.stats.get(listing.listingType, listing.propertyType, listing.currency, listing.city);
      const match = scoreListing(listing, enriched.pref, { now, typicalPricePerSqm: typical });
      if (match) scored.push(match);
    }

    const sorted = sortMatches(scored);
    const scores = sorted.map((item) => item.score);
    const sampleLimit = Math.max(1, Math.min(200, opts.sampleLimit ?? 30));

    return {
      candidates: candidates.length,
      passedHardFilters: passed.length,
      scored: sorted.length,
      scores,
      best: scores.length ? round1(scores[0]) : 0,
      median: medianNumber(scores) ?? 0,
      sample: sorted.slice(0, sampleLimit).map((item) => ({ listingId: item.listing.id, score: item.score })),
    };
  }

  rankListings(listings: readonly Listing[], pref: Preference, opts: RecommendationOptions & { allowFallback?: boolean } = {}): MatchPage {
    const minScore = Number.isFinite(opts.minScore) ? (opts.minScore as number) : DEFAULT_MIN_SCORE;
    // 0 is a valid limit: it means "count everything, return nothing" and is
    // how the disabled-engine path reports zero results. Callers that actually
    // want items get the default page size; wide admin sweeps are capped at
    // 200 instead of 50 so a lowered minScore really does surface more (and,
    // with paging, everything the candidate pool holds).
    const limit = Math.max(0, Math.min(200, opts.limit ?? 10));
    const offset = Math.max(0, opts.offset ?? 0);
    const now = opts.now ?? new Date();
    const allowFallback = opts.allowFallback === true;

    const passed = listings.filter((listing) => passesHardFilters(listing, pref));
    const scored: ScoredListing[] = [];
    for (const listing of passed) {
      const match = this.scoreListingOrFallback(listing, pref, { now, typicalPricePerSqm: null }, allowFallback);
      if (match && match.score >= minScore) scored.push(match);
    }

    const sorted = sortMatches(scored);
    const items = limit === 0 ? [] : sorted.slice(offset, offset + limit);

    return {
      items: items.map(({ listing, score, breakdown, reasons }) => ({
        listing,
        score,
        breakdown,
        reasons,
      })),
      candidates: listings.length,
      passedHardFilters: passed.length,
      passedThreshold: sorted.length,
      returned: items.length,
      minScore,
    };
  }

  private scoreListingOrFallback(
    listing: Listing,
    pref: Preference,
    ctx: ScoreContext,
    allowFallback: boolean,
  ): ScoredListing | null {
    const scored = scoreListing(listing, pref, ctx);
    if (scored) return scored;
    if (!allowFallback) return null;
    // No comparable preference signal exists for this listing. Scoring it ~100
    // made cold-start listings pass every threshold (so minScore appeared to
    // have no effect) and collapsed the ranking into near-ties. A neutral prior
    // of 50, nudged by listing quality, keeps cold-start results usable while
    // making the admin threshold behave as advertised.
    const boost = qualityBoost(listing, ctx.now);
    return {
      listing,
      score: round1(Math.min(100, 50 * boost)),
      breakdown: {},
      reasons: [{ code: 'DEFAULT_RECOMMENDATION', tone: 'good', text: 'A good starting point for you' }],
      qualityBoost: boost,
    };
  }

  async rankPropertyEntities(
    entities: readonly PropertyEntity[],
    pref: Preference,
    opts: RecommendationOptions & { typicalFor?: (listing: Listing) => Promise<number | null> } = {},
  ): Promise<{ items: MatchEntityResult[]; candidates: number; passedHardFilters: number; passedThreshold: number; returned: number; minScore: number }> {
    const listings = entities.map(toListing);
    const minScore = await this.resolveMinScore(opts.minScore);
    const limit = Math.max(0, Math.min(200, opts.limit ?? 10));
    const offset = Math.max(0, opts.offset ?? 0);
    const now = opts.now ?? new Date();
    const passed = listings.filter((listing) => passesHardFilters(listing, pref));
    const scored: Array<ScoredListing & { entity: PropertyEntity }> = [];
    const entityById = new Map(listings.map((listing, index) => [listing.id, entities[index]]));

    for (const listing of passed) {
      const typical = opts.typicalFor
        ? await opts.typicalFor(listing)
        : await this.stats.get(listing.listingType, listing.propertyType, listing.currency, listing.city);
      const match = scoreListing(listing, pref, { now, typicalPricePerSqm: typical });
      const entity = entityById.get(listing.id);
      if (!entity) continue;
      if (match && match.score >= minScore) {
        scored.push({ ...match, entity });
      }
    }

    const sorted = sortMatches(scored) as Array<ScoredListing & { entity: PropertyEntity }>;
    const items = limit === 0 ? [] : sorted.slice(offset, offset + limit);
    return {
      items: items.map((item) => ({
        entity: item.entity,
        listing: item.listing,
        score: item.score,
        breakdown: item.breakdown,
        reasons: item.reasons,
      })),
      candidates: listings.length,
      passedHardFilters: passed.length,
      passedThreshold: sorted.length,
      returned: items.length,
      minScore,
    };
  }

  /**
   * Scores an explicit set of listings with no threshold and no cutoff. Used to
   * audit the score distribution of the results a user was actually shown.
   */
  async scoreAllEntities(
    entities: readonly PropertyEntity[],
    pref: Preference,
    opts: { now?: Date } = {},
  ): Promise<Array<{ entity: PropertyEntity; listing: Listing; score: number }>> {
    const now = opts.now ?? new Date();
    const out: Array<{ entity: PropertyEntity; listing: Listing; score: number }> = [];

    for (const entity of entities) {
      const listing = toListing(entity);
      const typical = await this.stats.get(listing.listingType, listing.propertyType, listing.currency, listing.city);
      const match = scoreListing(listing, pref, { now, typicalPricePerSqm: typical });
      out.push({ entity, listing, score: match ? match.score : 0 });
    }

    return out.sort((a, b) => b.score - a.score);
  }

  async similarListing(
    basePropertyId: string,
    deviceId?: string | null,
    customerId?: string | null,
    limit = 6,
    minScore?: number,
  ): Promise<MatchPage> {
    const baseEntity = await this.propertyRepo.findOne({ where: { id: basePropertyId } });
    if (!baseEntity || !baseEntity.isAvailable || baseEntity.showOnLandingPage === false) {
      throw new NotFoundException('Listing not found');
    }
    const base = toListing(baseEntity);
    const pref = this.preferenceFromListing(base, deviceId, customerId);
    return this.recommendForUser(pref, {
      limit,
      // undefined here means "use whatever the admin configured"
      minScore: await this.resolveMinScore(minScore),
      deviceId: deviceId ?? null,
      customerId: customerId ?? null,
      personalize: false,
    });
  }

  preferenceFromListing(base: Listing, deviceId?: string | null, customerId?: string | null): Preference {
    return {
      listingType: base.listingType,
      // The base listing's kind is a real constraint here: "similar to this
      // rental" must stay within rentals even when the threshold drops.
      requestedListingType: true,
      currency: base.currency,
      propertyTypes: [base.propertyType],
      budgetMin: base.price > 0 ? base.price * 0.8 : undefined,
      budgetMax: base.price > 0 ? base.price * 1.2 : undefined,
      bedrooms: base.bedrooms,
      bathrooms: base.bathrooms,
      minSizeSqm: base.sizeSqm ?? undefined,
      location: {
        lat: base.lat ?? undefined,
        lon: base.lon ?? undefined,
        radiusKm: 2,
        areas: base.area ? [base.area] : undefined,
        district: base.district,
        city: base.city,
      },
      amenities: base.amenities,
      excludeIds: [base.id],
      deviceId: deviceId ?? undefined,
      customerId: customerId ?? undefined,
    };
  }

  private async enrichPreference(
    pref: Preference,
    opts: RecommendForUserOptions,
    historyLimit: number,
    adminWeights: Preference['weights'],
  ): Promise<{ pref: Preference; profile: BehavioralProfile | null }> {
    const personalize = opts.personalize !== false;
    const deviceId = opts.deviceId ?? null;
    const customerId = opts.customerId ?? null;
    let profile: BehavioralProfile | null = null;
    if (personalize) {
      try {
        profile = await this.activity.buildBehavioralProfile(deviceId, customerId, historyLimit);
      } catch {
        profile = null;
      }
    }
    const templatePayload = profile ? {} : await this.getTemplatePayload(deviceId, customerId, opts.templateKey);

    const bounds = profilePriceBounds(profile);
    const locationFromProfile = profile?.lat != null || profile?.areas?.length || profile?.district || profile?.city
      ? {
          lat: profile?.lat ?? undefined,
          lon: profile?.lon ?? undefined,
          radiusKm: DEFAULT_RADIUS_KM,
          areas: profile?.areas,
          district: profile?.district,
          city: profile?.city,
          // Inferred from history: ranks by proximity, but must never prune the
          // candidate pool, or a cold device would only ever see its last area.
          derived: true,
        }
      : undefined;
    const locationFromTemplate = templatePayload.lat != null || templatePayload.areas?.length || templatePayload.district || templatePayload.city
      ? {
          lat: templatePayload.lat,
          lon: templatePayload.lon,
          radiusKm: templatePayload.radiusKm ?? DEFAULT_RADIUS_KM,
          areas: templatePayload.areas,
          district: templatePayload.district,
          city: templatePayload.city,
          explicitRadius: templatePayload.radiusKm != null,
          derived: true,
        }
      : undefined;

    const inferredPropertyTypes = mergeArrays(pref.propertyTypes, profile?.propertyTypes, templatePayload.propertyTypes);
    const inferredListingType = pref.requestedListingType
      ? pref.listingType
      : profile?.listingType ?? templatePayload.listingType ?? pref.listingType;

    const merged: Preference = {
      ...pref,
      listingType: inferredListingType,
      propertyTypes: inferredPropertyTypes,
      candidatePropertyTypes: pref.candidatePropertyTypes ?? inferredPropertyTypes,
      budgetMin: mergeNumbers(templatePayload.budgetMin, bounds.budgetMin, pref.budgetMin),
      budgetMax: mergeNumbers(templatePayload.budgetMax, bounds.budgetMax, pref.budgetMax),
      bedrooms: mergeNumbers(templatePayload.bedrooms, profile?.bedrooms, pref.bedrooms),
      bathrooms: mergeNumbers(templatePayload.bathrooms, profile?.bathrooms, pref.bathrooms),
      minSizeSqm: mergeNumbers(templatePayload.minSizeSqm, profile?.sizeSqm, pref.minSizeSqm),
      location: pref.location ?? locationFromProfile ?? locationFromTemplate,
      amenities: mergeArrays(pref.amenities, profile?.amenities, templatePayload.amenities),
      mustHaveAmenities: mergeArrays(pref.mustHaveAmenities, undefined, templatePayload.mustHaveAmenities),
      query: pref.query ?? profile?.query,
      behavioralProfile: profile,
      weights: pref.weights ? { ...adminWeights, ...pref.weights } : adminWeights,
    };

    return { pref: merged, profile };
  }

  private async getTemplatePayload(
    deviceId: string | null,
    customerId: string | null,
    requestTemplateKey?: string | null,
  ): Promise<TemplatePayload> {
    try {
      const saved = await this.activity.getTemplate(deviceId, customerId);
      const savedKey = this.templateKey(saved);
      const key = String(requestTemplateKey || '').trim().toLowerCase() || savedKey;
      if (!key) return {};
      const rows = await this.settings.listTemplates(true);
      const dbTemplate = rows.find((item) => item.key === key);
      const fallbackTemplate = this.settings.getTemplate(key);
      return parseTemplatePayload(dbTemplate?.payloadJson ?? fallbackTemplate?.payloadJson);
    } catch {
      return {};
    }
  }

  private templateKey(template: RecommendationProfileEntity | DeviceIdentityEntity | null | undefined): string {
    if (!template) return '';
    return String(template.templateKey || '').trim().toLowerCase();
  }

  async rankWithStats(listings: readonly Listing[], pref: Preference, opts: RecommendationOptions): Promise<MatchPage> {
    const now = opts.now ?? new Date();
    const minScore = await this.resolveMinScore(opts.minScore);
    const passed = listings.filter((listing) => passesHardFilters(listing, pref));
    const scored: ScoredListing[] = [];

    for (const listing of passed) {
      const typical = await this.stats.get(listing.listingType, listing.propertyType, listing.currency, listing.city);
      const match = scoreListing(listing, pref, { now, typicalPricePerSqm: typical });
      if (match && match.score >= minScore) scored.push(match);
    }

    const sorted = sortMatches(scored);
    const limit = Math.max(0, Math.min(200, opts.limit ?? 10));
    const offset = Math.max(0, opts.offset ?? 0);
    const items = limit === 0 ? [] : sorted.slice(offset, offset + limit);
    return {
      items,
      candidates: listings.length,
      passedHardFilters: passed.length,
      passedThreshold: sorted.length,
      returned: items.length,
      minScore,
    };
  }
}
