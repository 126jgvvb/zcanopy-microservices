import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { MoreThan, Repository } from 'typeorm';
import { CustomerSearchEntity } from '../entity/customer-search.entity';
import { DemandGapEntity } from './entity/demand-gap.entity';
import { RecommendationSettingsService } from '../matching/settings.service';
import { normalizeToken } from '../matching/scoring/type-similarity';

interface Aggregate {
  areaKey: string;
  areaLabel: string;
  subCounty: string;
  district: string;
  propertyType: string;
  listingKind: string;
  searchIds: number[];
  identities: Set<string>;
  sessions: Set<string>;
  bestScores: number[];
  medianScores: number[];
  weakRatios: number[];
  minPrices: number[];
  maxPrices: number[];
  hardCount: number;
  sampleQuery: string;
  firstSeen: Date;
  lastSeen: Date;
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  if (!sorted.length) return 0;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function bandLabel(min: number, max: number, kind: string): string {
  if (!min && !max) return 'any price';
  const fmt = (value: number) => `${Math.round(value / 1000)}k`;
  if (min && max) return `${fmt(min)}-${fmt(max)} UGX/${kind === 'sale' ? 'total' : 'month'}`;
  if (max) return `up to ${fmt(max)} UGX/${kind === 'sale' ? 'total' : 'month'}`;
  return `from ${fmt(min)} UGX/${kind === 'sale' ? 'total' : 'month'}`;
}

/**
 * Rolls audited searches up into per-area demand gaps and keeps the severity
 * classification live against the *current* admin thresholds, so changing N
 * reclassifies existing searches on the next tick instead of stranding them.
 */
@Injectable()
export class DemandGapService {
  private readonly logger = new Logger(DemandGapService.name);

  constructor(
    @InjectRepository(CustomerSearchEntity)
    private readonly searchRepo: Repository<CustomerSearchEntity>,
    @InjectRepository(DemandGapEntity)
    private readonly gapRepo: Repository<DemandGapEntity>,
    private readonly settings: RecommendationSettingsService,
  ) {}

  async refresh(): Promise<{
    gaps: number;
    qualifying: number;
    auditedSearches: number;
    nearest: Array<{ areaKey: string; deviceCount: number; searchCount: number; severity: string }>;
  }> {
    const { alerts } = await this.settings.getSettings();
    const since = new Date(Date.now() - alerts.gapWindowDays * 86_400_000);

    const rows = await this.searchRepo.find({
      where: { createdAt: MoreThan(since), auditedAt: MoreThan(new Date(0)) },
      order: { createdAt: 'DESC' },
      take: 2000,
    });

    const audited = rows.filter((row) => row.auditedAt != null);
    const groups = this.aggregate(audited, alerts.weakScoreThreshold, alerts.weakRatio);

    let qualifying = 0;
    let failed = 0;
    const nearMisses: Array<{ areaKey: string; deviceCount: number; searchCount: number; severity: string }> = [];

    for (const group of groups.values()) {
      // Remember the closest-to-qualifying groups so a "0 qualifying" result can
      // be read as "N seekers, bar is M" instead of a mystery.
      nearMisses.push({
        areaKey: group.areaKey,
        deviceCount: group.identities.size || group.searchIds.length,
        searchCount: group.searchIds.length,
        severity: group.hardCount >= Math.ceil(group.searchIds.length / 2) ? 'hard' : 'soft',
      });

      try {
        const gap = await this.upsert(group, alerts);
        if (gap) qualifying += 1;
      } catch (err) {
        // One malformed or racing group must not abandon the rest of the window,
        // and must not stop stale gaps from being expired below.
        failed += 1;
        this.logger.warn(`Demand gap ${group.areaKey} failed: ${(err as Error).message}`);
      }
    }

    await this.expireStale(since).catch((err: Error) => this.logger.warn(`Gap expiry skipped: ${err.message}`));

    if (failed) this.logger.warn(`Demand gap refresh: ${failed} of ${groups.size} groups failed`);

    const nearest = nearMisses
      .sort((a, b) => b.deviceCount - a.deviceCount || b.searchCount - a.searchCount)
      .slice(0, 3);

    if (groups.size || audited.length) {
      this.logger.log(
        `Demand gaps refreshed: groups=${groups.size} qualifying=${qualifying} failed=${failed} auditedSearches=${audited.length} need>=${alerts.minSearchesPerGap} seekers (or 2x searches) per group`,
      );
    }
    return { gaps: groups.size, qualifying, auditedSearches: audited.length, nearest };
  }

  private aggregate(searches: readonly CustomerSearchEntity[], weakThreshold: number, weakRatio: number): Map<string, Aggregate> {
    const out = new Map<string, Aggregate>();

    for (const search of searches) {
      const area = normalizeToken(search.subCounty || search.location) || normalizeToken(search.district);
      if (!area && !normalizeToken(search.district)) continue;

      const propertyType = normalizeToken(search.propertyType) || 'any';
      const listingKind = search.listingKind === 'sale' ? 'sale' : 'rent';

      // Severity is recomputed here rather than read back from the row so a
      // threshold change takes effect without re-auditing thousands of searches.
      const samples = parseSamples(search.scoreSamplesJson);
      const best = search.bestScore || (samples.length ? Math.max(...samples) : 0);
      const ratio = samples.length
        ? samples.filter((score) => score < weakThreshold).length / samples.length
        : search.weakRatio || 0;
      const severity = best < weakThreshold ? 'hard' : ratio >= weakRatio ? 'soft' : null;
      if (!severity) continue;

      const areaKey = `${area || normalizeToken(search.district) || 'unknown'}|${propertyType}|${listingKind}`;
      let group = out.get(areaKey);
      if (!group) {
        group = {
          areaKey,
          areaLabel: (search.subCounty || search.location || search.district || '').trim(),
          subCounty: search.subCounty || '',
          district: search.district || '',
          propertyType: search.propertyType || '',
          listingKind,
          searchIds: [],
          identities: new Set<string>(),
          sessions: new Set<string>(),
          bestScores: [],
          medianScores: [],
          weakRatios: [],
          minPrices: [],
          maxPrices: [],
          hardCount: 0,
          sampleQuery: '',
          firstSeen: search.createdAt,
          lastSeen: search.createdAt,
        };
        out.set(areaKey, group);
      }

      group.searchIds.push(Number(search.id));
      if (search.deviceId) group.identities.add(`device:${search.deviceId}`);
      else if (search.customerId) group.identities.add(`customer:${search.customerId}`);
      if (search.sessionId) group.sessions.add(search.sessionId);
      group.bestScores.push(best);
      group.medianScores.push(search.medianScore || 0);
      group.weakRatios.push(Math.max(ratio, search.weakRatio || 0));
      if (search.minPrice > 0) group.minPrices.push(search.minPrice);
      if (search.maxPrice > 0) group.maxPrices.push(search.maxPrice);
      if (severity === 'hard') group.hardCount += 1;
      if (!group.sampleQuery && search.query) group.sampleQuery = search.query;
      if (new Date(search.createdAt) < new Date(group.firstSeen)) group.firstSeen = search.createdAt;
      if (new Date(search.createdAt) > new Date(group.lastSeen)) group.lastSeen = search.createdAt;
      if (!group.areaLabel && search.subCounty) group.areaLabel = search.subCounty;
    }

    return out;
  }

  private async upsert(group: Aggregate, alerts: { minSearchesPerGap: number }): Promise<DemandGapEntity | null> {
    const searchCount = group.searchIds.length;
    const deviceCount = group.identities.size || searchCount;
    const weakRatio = round1(median(group.weakRatios));
    const bestScore = round1(median(group.bestScores));
    const severity = group.hardCount >= Math.ceil(searchCount / 2) ? 'hard' : 'soft';

    // Needs either enough distinct people or enough repeat searches to be real.
    if (deviceCount < alerts.minSearchesPerGap && searchCount < alerts.minSearchesPerGap * 2) return null;

    const existing = await this.gapRepo.findOne({ where: { areaKey: group.areaKey, severity } });
    const row =
      existing ??
      this.gapRepo.create({
        areaKey: group.areaKey,
        severity,
        firstSeenAt: group.firstSeen,
        status: 'open',
      });

    row.areaLabel = group.areaLabel || row.areaLabel;
    row.subCounty = group.subCounty;
    row.district = group.district;
    row.propertyType = group.propertyType;
    row.listingKind = group.listingKind;
    row.minPrice = Math.round(median(group.minPrices)) || row.minPrice;
    row.maxPrice = Math.round(median(group.maxPrices)) || row.maxPrice;
    row.searchCount = searchCount;
    row.deviceCount = deviceCount;
    row.sessionCount = group.sessions.size;
    row.bestScore = bestScore;
    row.medianScore = round1(median(group.medianScores));
    row.weakRatio = weakRatio;
    row.sampleQuery = group.sampleQuery || row.sampleQuery;
    row.lastSeenAt = group.lastSeen;

    // Volume weighted by how hopeless the results were: a hard gap with many
    // distinct searchers outranks a soft gap with a few.
    row.demandScore = round1(Math.min(100, deviceCount * 6 + weakRatio * 30 + (severity === 'hard' ? 25 : 0)));

    return this.gapRepo.save(row);
  }

  private async expireStale(since: Date): Promise<void> {
    await this.gapRepo
      .createQueryBuilder()
      .update(DemandGapEntity)
      .set({ status: 'expired' })
      .where('status = :status', { status: 'open' })
      .andWhere('lastSeenAt < :since', { since })
      .execute();
  }

  /** Gaps eligible for a broker alert right now. */
  async listAlertable(opts: { limit: number; cooldownDays: number }): Promise<DemandGapEntity[]> {
    const cutoff = new Date(Date.now() - opts.cooldownDays * 86_400_000);
    return this.gapRepo
      .createQueryBuilder('gap')
      .where('gap.status IN (:...statuses)', { statuses: ['open', 'alerted'] })
      .andWhere('(gap.alertedAt IS NULL OR gap.alertedAt < :cutoff)', { cutoff })
      .orderBy('gap.demandScore', 'DESC')
      .addOrderBy('gap.lastSeenAt', 'DESC')
      .take(Math.max(1, Math.min(20, opts.limit)))
      .getMany();
  }

  async list(opts: { page?: number; limit?: number; status?: string; severity?: string }): Promise<{ gaps: DemandGapEntity[]; total: number; page: number; limit: number }> {
    const page = Math.max(1, Number(opts.page) || 1);
    const limit = Math.max(1, Math.min(100, Number(opts.limit) || 20));
    const qb = this.gapRepo.createQueryBuilder('gap').orderBy('gap.demandScore', 'DESC').addOrderBy('gap.lastSeenAt', 'DESC');
    if (opts.status) qb.andWhere('gap.status = :status', { status: opts.status });
    if (opts.severity) qb.andWhere('gap.severity = :severity', { severity: opts.severity });
    const [gaps, total] = await qb.skip((page - 1) * limit).take(limit).getManyAndCount();
    return { gaps, total, page, limit };
  }

  describe(gap: DemandGapEntity): string {
    return `${gap.propertyType || 'property'} in ${gap.areaLabel || gap.district || 'your area'} · ${bandLabel(gap.minPrice, gap.maxPrice, gap.listingKind)}`;
  }
}

function parseSamples(raw: string | null | undefined): number[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.map((value) => Number(value)).filter((value) => Number.isFinite(value));
  } catch {
    return [];
  }
}
