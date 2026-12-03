import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { PropertyEntity } from '../../entity/property.entity';
import { MIN_SAMPLES_FOR_MEDIAN } from '../scoring/constants';

interface StatRow {
  listing_type: string;
  property_type: string;
  city: string;
  samples: string | number;
  median: string | number | null;
}

function statKey(listingType: string, propertyType: string, currency: string, city: string): string {
  return [listingType, propertyType, currency, city].map((value) => String(value ?? '').trim().toLowerCase()).join('|');
}

export function medianNumber(values: readonly number[]): number | null {
  const sorted = values.filter((value) => Number.isFinite(value)).sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function selectTypicalPrice(
  narrow: ReadonlyMap<string, number | null>,
  broad: ReadonlyMap<string, number | null>,
  listingType: string,
  propertyType: string,
  currency: string,
  city: string,
): number | null {
  const narrowValue = narrow.get(statKey(listingType, propertyType, currency, city));
  if (narrowValue != null) return narrowValue;
  return broad.get(statKey(listingType, propertyType, currency, '*')) ?? null;
}

@Injectable()
export class MarketStatsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(MarketStatsService.name);
  private readonly narrow = new Map<string, number | null>();
  private readonly broad = new Map<string, number | null>();
  private refreshedAt = 0;
  private refreshing: Promise<void> | null = null;
  private refreshTimer: ReturnType<typeof setInterval> | null = null;
  private readonly ttlMs = 60 * 60 * 1000;

  constructor(
    @InjectRepository(PropertyEntity)
    private readonly propertyRepo: Repository<PropertyEntity>,
  ) {}

  onModuleInit(): void {
    void this.refresh();
    this.refreshTimer = setInterval(() => {
      void this.refresh();
    }, this.ttlMs);
  }

  onModuleDestroy(): void {
    if (this.refreshTimer) {
      clearInterval(this.refreshTimer);
      this.refreshTimer = null;
    }
  }

  async get(
    listingType: string,
    propertyType: string,
    currency: string,
    city?: string,
  ): Promise<number | null> {
    await this.ensureFresh();
    return selectTypicalPrice(
      this.narrow,
      this.broad,
      listingType,
      propertyType,
      currency,
      city || 'unknown',
    );
  }

  async refresh(): Promise<void> {
    if (this.refreshing) return this.refreshing;
    const now = Date.now();
    this.refreshing = (async () => {
      try {
        const narrowRows = await this.propertyRepo
          .createQueryBuilder('property')
          .select("LOWER(COALESCE(NULLIF(property.listingKind, ''), 'rent'))", 'listing_type')
          .addSelect('LOWER(property.propertyType)', 'property_type')
          .addSelect(
            "LOWER(COALESCE(NULLIF(property.district, ''), NULLIF(property.location, ''), 'Kampala'))",
            'city',
          )
          .addSelect('COUNT(*)', 'samples')
          .addSelect(
            "PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY (property.price::numeric / property.areaSqm::numeric))",
            'median',
          )
          .where('property.isAvailable = :isAvailable', { isAvailable: true })
          .andWhere('property.showOnLandingPage = :showOnLandingPage', { showOnLandingPage: true })
          .andWhere('property.price > 0')
          .andWhere('property.areaSqm > 0')
          .groupBy('1')
          .addGroupBy('2')
          .addGroupBy('3')
          .getRawMany<StatRow>();

        const broadRows = await this.propertyRepo
          .createQueryBuilder('property')
          .select("LOWER(COALESCE(NULLIF(property.listingKind, ''), 'rent'))", 'listing_type')
          .addSelect('LOWER(property.propertyType)', 'property_type')
          .addSelect("'unknown'", 'city')
          .addSelect('COUNT(*)', 'samples')
          .addSelect(
            "PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY (property.price::numeric / property.areaSqm::numeric))",
            'median',
          )
          .where('property.isAvailable = :isAvailable', { isAvailable: true })
          .andWhere('property.showOnLandingPage = :showOnLandingPage', { showOnLandingPage: true })
          .andWhere('property.price > 0')
          .andWhere('property.areaSqm > 0')
          .groupBy('1')
          .addGroupBy('2')
          .addGroupBy('3')
          .getRawMany<StatRow>();

        this.narrow.clear();
        this.broad.clear();

        for (const row of narrowRows) {
          const count = Number(row.samples);
          if (count >= MIN_SAMPLES_FOR_MEDIAN && row.median != null) {
            const value = Number(row.median);
            this.narrow.set(
              statKey(row.listing_type, row.property_type, 'ugx', row.city || 'unknown'),
              Number.isFinite(value) ? value : null,
            );
          }
        }

        for (const row of broadRows) {
          const count = Number(row.samples);
          if (count >= MIN_SAMPLES_FOR_MEDIAN && row.median != null) {
            const value = Number(row.median);
            this.broad.set(
              statKey(row.listing_type, row.property_type, 'ugx', '*'),
              Number.isFinite(value) ? value : null,
            );
          }
        }

        this.refreshedAt = now;
      } catch (err) {
        this.logger.warn(`Market stats refresh failed: ${(err as Error).message}`);
      } finally {
        this.refreshing = null;
      }
    })();

    return this.refreshing;
  }

  private async ensureFresh(): Promise<void> {
    if (!this.refreshing && (!this.refreshedAt || Date.now() - this.refreshedAt > this.ttlMs)) {
      await this.refresh();
    }
  }
}
