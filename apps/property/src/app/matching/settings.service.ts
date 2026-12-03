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
    const row = await this.settingsRepo.findOne({ where: { key: GLOBAL_SETTINGS_KEY } });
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

  async updateSettings(input: Partial<AlgorithmSettings>): Promise<AlgorithmSettings> {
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
    return this.templatesRepo.find({
      where,
      order: { sortOrder: 'ASC', name: 'ASC' },
    });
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
