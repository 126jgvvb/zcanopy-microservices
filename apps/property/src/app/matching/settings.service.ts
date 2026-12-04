import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { RecommendationSettingEntity } from './entity/recommendation-setting.entity';
import { RecommendationTemplateEntity } from './entity/recommendation-template.entity';
import type { Weights } from './domain/types';
import { DEFAULT_HISTORY_LIMIT, DEFAULT_MIN_SCORE, DEFAULT_WEIGHTS } from './scoring/constants';

export interface AlgorithmSettings {
  weights: Weights;
  minScore: number;
  historyLimit: number;
  enabled: boolean;
}

const GLOBAL_SETTINGS_KEY = 'global';

function cleanWeights(raw: unknown): Weights {
  const out = { ...DEFAULT_WEIGHTS };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const key of Object.keys(out) as Array<keyof Weights>) {
    const value = (raw as Record<string, unknown>)[key];
    const parsed = Number(value);
    if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 1) {
      (out as Record<string, number>)[key] = parsed;
    }
  }
  return out;
}

@Injectable()
export class RecommendationSettingsService {
  constructor(
    @InjectRepository(RecommendationSettingEntity)
    private readonly settingsRepo: Repository<RecommendationSettingEntity>,
    @InjectRepository(RecommendationTemplateEntity)
    private readonly templatesRepo: Repository<RecommendationTemplateEntity>,
  ) {}

  async getSettings(): Promise<AlgorithmSettings> {
    let row: RecommendationSettingEntity | null = null;
    try {
      row = await this.settingsRepo.findOne({ where: { key: GLOBAL_SETTINGS_KEY } });
    } catch {
      row = null;
    }
    let parsed: Record<string, unknown> = {};
    if (row?.valueJson) {
      try {
        parsed = JSON.parse(row.valueJson) as Record<string, unknown>;
      } catch {
        parsed = {};
      }
    }
    return {
      weights: cleanWeights(parsed.weights),
      minScore: Number.isFinite(Number(parsed.minScore)) ? Math.min(100, Math.max(0, Number(parsed.minScore))) : DEFAULT_MIN_SCORE,
      historyLimit: Number.isFinite(Number(parsed.historyLimit)) ? Math.min(50, Math.max(1, Number(parsed.historyLimit))) : DEFAULT_HISTORY_LIMIT,
      enabled: parsed.enabled == null ? true : Boolean(parsed.enabled),
    };
  }

  async updateSettings(input: Partial<Omit<AlgorithmSettings, 'weights'>> & { weights?: unknown }): Promise<AlgorithmSettings> {
    const current = await this.getSettings();
    const next: AlgorithmSettings = {
      weights: input.weights ? cleanWeights(input.weights) : current.weights,
      minScore: input.minScore != null ? Math.min(100, Math.max(0, Number(input.minScore))) : current.minScore,
      historyLimit:
        input.historyLimit != null
          ? Math.min(50, Math.max(1, Number(input.historyLimit)))
          : current.historyLimit,
      enabled: input.enabled == null ? current.enabled : Boolean(input.enabled),
    };

    const row =
      (await this.settingsRepo.findOne({ where: { key: GLOBAL_SETTINGS_KEY } })) ??
      this.settingsRepo.create({ key: GLOBAL_SETTINGS_KEY });
    row.valueJson = JSON.stringify(next);
    await this.settingsRepo.save(row);
    return next;
  }

  async listTemplates(activeOnly: boolean): Promise<RecommendationTemplateEntity[]> {
    const where = activeOnly ? { active: true } : {};
    try {
      const rows = await this.templatesRepo.find({
        where,
        order: { sortOrder: 'ASC', name: 'ASC' },
      });
      return rows.length ? rows : this.getBuiltinTemplates();
    } catch {
      return this.getBuiltinTemplates();
    }
  }

  private toFallbackTemplate(input: {
    key: string;
    name: string;
    category: string;
    description: string;
    sortOrder: number;
    payload: Record<string, unknown>;
  }): RecommendationTemplateEntity {
    const now = new Date();
    return {
      key: input.key,
      name: input.name,
      category: input.category,
      description: input.description,
      active: true,
      sortOrder: input.sortOrder,
      payloadJson: JSON.stringify(input.payload),
      createdAt: now,
      updatedAt: now,
    } as RecommendationTemplateEntity;
  }

  getBuiltinTemplates(): RecommendationTemplateEntity[] {
    return [
      this.toFallbackTemplate({
        key: 'student_room',
        name: 'Student / Room seeker',
        category: 'Rooms',
        description: 'Single rooms, double rooms and self-contained units.',
        sortOrder: 10,
        payload: {
          listingType: 'rent',
          propertyTypes: ['Single Room', 'Double Room', 'Self-contained', 'Studio'],
        },
      }),
      this.toFallbackTemplate({
        key: 'family_home',
        name: 'Family home',
        category: 'Houses',
        description: 'Bungalows, townhouses and larger family rentals.',
        sortOrder: 20,
        payload: {
          listingType: 'rent',
          propertyTypes: ['Bungalow', 'Townhouse', 'Condominium', 'Apartment', 'House'],
        },
      }),
      this.toFallbackTemplate({
        key: 'city_professional',
        name: 'City professional',
        category: 'Apartments',
        description: 'Studios, condominiums and self-contained apartments.',
        sortOrder: 30,
        payload: {
          listingType: 'rent',
          propertyTypes: ['Studio', 'Self-contained', 'Condominium', 'Apartment'],
        },
      }),
      this.toFallbackTemplate({
        key: 'business_space',
        name: 'Business space',
        category: 'Commercial',
        description: 'Shop units, stalls, plazas, storage and depots.',
        sortOrder: 40,
        payload: {
          listingType: 'rent',
          propertyTypes: ['Shop Unit', 'Stall', 'Mall', 'Plaza', 'Corporate Tower', 'Storage', 'Depot', 'Shops Below, Flats Above'],
        },
      }),
      this.toFallbackTemplate({
        key: 'land_buyer',
        name: 'Land buyer',
        category: 'Land',
        description: 'Plots, farmland, acreage and Mailo land.',
        sortOrder: 50,
        payload: {
          listingType: 'sale',
          propertyTypes: ['Plot of Land', 'Farmland', 'Acreage', 'Mailo Land'],
        },
      }),
    ];
  }

  getTemplate(key: string): RecommendationTemplateEntity | undefined {
    const clean = String(key || '').trim().toLowerCase();
    if (!clean) return undefined;
    return this.getBuiltinTemplates().find((item) => item.key === clean);
  }

  async saveTemplate(input: Partial<RecommendationTemplateEntity> & { key: string }): Promise<RecommendationTemplateEntity> {
    const key = String(input.key || '').trim().toLowerCase();
    if (!key) throw new Error('template key is required');
    const existing = await this.templatesRepo.findOne({ where: { key } });
    const row =
      existing ??
      this.templatesRepo.create({
        key,
        name: key,
        category: 'general',
        payloadJson: '{}',
      });

    row.name = String(input.name ?? row.name).trim() || key;
    row.category = String(input.category ?? row.category).trim() || 'general';
    row.description = String(input.description ?? row.description).trim();
    row.active = input.active == null ? row.active : Boolean(input.active);
    row.sortOrder = Number.isFinite(Number(input.sortOrder)) ? Number(input.sortOrder) : row.sortOrder;
    row.payloadJson = typeof input.payloadJson === 'string' ? input.payloadJson : '{}';
    return this.templatesRepo.save(row);
  }

  async deleteTemplate(key: string): Promise<number> {
    const cleanKey = String(key || '').trim().toLowerCase();
    const result = await this.templatesRepo.delete({ key: cleanKey });
    return Number(result.affected ?? 0);
  }
}
