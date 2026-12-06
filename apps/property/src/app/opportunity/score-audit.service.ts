import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, IsNull, MoreThan, Repository } from 'typeorm';
import { CustomerSearchEntity } from '../entity/customer-search.entity';
import { PropertyEntity } from '../entity/property.entity';
import { MatchingService } from '../matching/matching.service';
import { RecommendationSettingsService } from '../matching/settings.service';
import type { Preference } from '../matching/domain/types';

/** How many of a search's own returned listings are re-scored. */
const MAX_RESULT_SAMPLE = 40;

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  if (!sorted.length) return 0;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

/**
 * Rebuilds the preference a recorded search represented. Deliberately loose on
 * the candidate side (no strict type / price floor) so the audit sees the whole
 * plausible pool and reports a fair distribution rather than a pre-filtered one.
 */
export function preferenceFromSearch(search: CustomerSearchEntity): Preference {
  const area = (search.subCounty || search.location || '').trim();
  const district = (search.district || '').trim();
  return {
    listingType: search.listingKind === 'sale' ? 'sale' : 'rent',
    currency: 'UGX',
    propertyTypes: search.propertyType ? [search.propertyType] : undefined,
    budgetMin: search.minPrice > 0 ? search.minPrice : undefined,
    budgetMax: search.maxPrice > 0 ? search.maxPrice : undefined,
    location:
      area || district
        ? {
            radiusKm: search.radius > 0 ? search.radius : 3,
            areas: area ? [area] : undefined,
            district: district || undefined,
          }
        : undefined,
    query: search.query || undefined,
    candidatePropertyTypes: undefined,
    candidateMinPrice: undefined,
    candidateMaxPrice: search.maxPrice > 0 ? search.maxPrice * 1.25 : undefined,
    deviceId: search.deviceId,
    customerId: search.customerId || undefined,
  };
}

export interface SearchAuditResult {
  searchId: number;
  bestScore: number;
  medianScore: number;
  weakRatio: number;
  severity: 'hard' | 'soft' | 'none';
  samples: number[];
  candidates: number;
}

/**
 * Turns raw searches into scored demand. Runs only from the background job —
 * never on the request path, because it scores whole candidate pools.
 */
@Injectable()
export class ScoreAuditService {
  private readonly logger = new Logger(ScoreAuditService.name);

  constructor(
    @InjectRepository(CustomerSearchEntity)
    private readonly searchRepo: Repository<CustomerSearchEntity>,
    @InjectRepository(PropertyEntity)
    private readonly propertyRepo: Repository<PropertyEntity>,
    private readonly matching: MatchingService,
    private readonly settings: RecommendationSettingsService,
  ) {}

  async auditPending(): Promise<{ audited: number; failed: number; waiting: number; searchesInWindow: number }> {
    const { alerts } = await this.settings.getSettings();
    const since = new Date(Date.now() - alerts.gapWindowDays * 86_400_000);

    // Distinguishes "the queue is empty" (no searches recorded at all) from
    // "everything is already audited" — both show up as audited: 0 otherwise.
    const [waiting, searchesInWindow] = await Promise.all([
      this.searchRepo.count({ where: { auditedAt: IsNull(), createdAt: MoreThan(since) } }),
      this.searchRepo.count({ where: { createdAt: MoreThan(since) } }),
    ]);

    const rows = await this.searchRepo.find({
      where: { auditedAt: IsNull(), createdAt: MoreThan(since) },
      order: { createdAt: 'DESC' },
      take: Math.max(1, Math.min(200, alerts.auditBatchSize)),
    });

    let audited = 0;
    let failed = 0;

    for (const row of rows) {
      try {
        const result = await this.audit(row, alerts.weakScoreThreshold);
        row.bestScore = result.bestScore;
        row.medianScore = result.medianScore;
        row.weakRatio = result.weakRatio;
        row.gapSeverity = result.severity;
        row.scoreSamplesJson = JSON.stringify(result.samples);
        row.auditedCandidates = result.candidates;
        row.auditedAt = new Date();
        await this.searchRepo.save(row);
        audited += 1;
      } catch (err) {
        failed += 1;
        // Stamp anyway: a search that cannot be scored must not be retried on
        // every tick and starve the rest of the queue.
        row.auditedAt = new Date();
        row.auditedCandidates = 0;
        await this.searchRepo.save(row).catch(() => undefined);
        this.logger.warn(`Search audit failed id=${row.id}: ${(err as Error).message}`);
      }
    }

    if (audited || failed) {
      this.logger.log(`Score audit: audited=${audited} failed=${failed} waiting=${waiting}`);
    }
    return { audited, failed, waiting, searchesInWindow };
  }

  async audit(search: CustomerSearchEntity, weakScoreThreshold: number): Promise<SearchAuditResult> {
    const pref = preferenceFromSearch(search);

    // A search that returned nothing is the strongest possible supply gap and
    // needs no scoring pass at all.
    const ids = parseIds(search.resultPropertyIdsJson);
    if (!search.resultCount && ids.length === 0) {
      return { searchId: Number(search.id), bestScore: 0, medianScore: 0, weakRatio: 1, severity: 'hard', samples: [], candidates: 0 };
    }

    let scores: number[] = [];
    let candidates = 0;

    if (ids.length > 0) {
      // Score exactly the listings the user was shown — the most faithful
      // reading of "the results were mostly poor".
      const entities = await this.propertyRepo.find({ where: { id: In(ids.slice(0, MAX_RESULT_SAMPLE)) } });
      const scored = await this.matching.scoreAllEntities(entities, pref);
      scores = scored.map((item) => item.score);
      candidates = entities.length;
    } else {
      const audit = await this.matching.auditPreference(pref, { sampleLimit: MAX_RESULT_SAMPLE });
      scores = audit.scores;
      candidates = audit.scored;
    }

    if (!scores.length) {
      return { searchId: Number(search.id), bestScore: 0, medianScore: 0, weakRatio: 1, severity: 'hard', samples: [], candidates };
    }

    const best = round1(Math.max(...scores));
    const medianScore = round1(median(scores));
    const weak = scores.filter((score) => score < weakScoreThreshold).length;
    const weakRatio = Math.round((weak / scores.length) * 1000) / 1000;
    const severity: SearchAuditResult['severity'] = best < weakScoreThreshold ? 'hard' : weakRatio >= 0.5 ? 'soft' : 'none';

    return {
      searchId: Number(search.id),
      bestScore: best,
      medianScore,
      weakRatio,
      severity,
      samples: scores.slice(0, MAX_RESULT_SAMPLE).map(round1),
      candidates,
    };
  }
}

function parseIds(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.map((item) => String(item ?? '').trim()).filter(Boolean) : [];
  } catch {
    return [];
  }
}
