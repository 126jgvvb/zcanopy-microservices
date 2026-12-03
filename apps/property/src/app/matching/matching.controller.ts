import { BadRequestException, Controller } from '@nestjs/common';
import { GrpcMethod } from '@nestjs/microservices';
import { ActivityService } from '../activity/activity.service';
import { PropertyService } from '../property.service';
import { MatchingService } from './matching.service';
import { RecommendationSettingsService } from './settings.service';
import { parseRecommendationRequest, preferenceFromRequest } from './dto/recommendation-query.dto';
import type { MatchEntityResult } from './matching.service';
import type { Weights } from './domain/types';

interface GrpcLocation {
  lat?: number;
  lon?: number;
  radiusKm?: number;
  areas?: string[];
  district?: string;
  city?: string;
  hasBox?: boolean;
  latMin?: number;
  latMax?: number;
  lonMin?: number;
  lonMax?: number;
  hasPoint?: boolean;
  hasRadius?: boolean;
}

interface GrpcWeights {
  location?: number;
  price?: number;
  bedrooms?: number;
  propertyType?: number;
  bathrooms?: number;
  size?: number;
  amenities?: number;
  textSearch?: number;
  personalization?: number;
}

interface GrpcRecommendationsRequest {
  listingType?: string;
  currency?: string;
  propertyTypes?: string[];
  budgetMin?: number;
  budgetMax?: number;
  bedrooms?: number;
  bathrooms?: number;
  minSizeSqm?: number;
  location?: GrpcLocation;
  amenities?: string[];
  mustHaveAmenities?: string[];
  weights?: GrpcWeights;
  minScore?: number;
  limit?: number;
  offset?: number;
  query?: string;
  deviceId?: string;
  customerId?: string;
  personalize?: boolean;
  strictPropertyType?: boolean;
  strictMinPrice?: boolean;
  hasBudgetMin?: boolean;
  hasBudgetMax?: boolean;
  hasBedrooms?: boolean;
  hasBathrooms?: boolean;
  hasMinSizeSqm?: boolean;
  hasMinScore?: boolean;
  hasLimit?: boolean;
  hasOffset?: boolean;
}

interface UpdateAdminRecommendationSettingsRequest {
  weightsJson?: string;
  minScore?: number;
  historyLimit?: number;
  enabled?: boolean;
}

interface SaveRecommendationTemplateRequest {
  key?: string;
  name?: string;
  category?: string;
  description?: string;
  active?: boolean;
  sortOrder?: number;
  payloadJson?: string;
}

function numberOrUndefined(value: number | undefined, present = true): number | undefined {
  return present && value != null ? value : undefined;
}

function weightInput(weights: GrpcWeights | undefined): Partial<Weights> | undefined {
  if (!weights) return undefined;
  const hasValue = Object.values(weights).some((value) => Number(value) > 0);
  if (!hasValue) return undefined;
  return weights as Partial<Weights>;
}

@Controller()
export class MatchingController {
  constructor(
    private readonly matching: MatchingService,
    private readonly settings: RecommendationSettingsService,
    private readonly activity: ActivityService,
    private readonly propertyService: PropertyService,
  ) {}

  @GrpcMethod('PropertyService', 'GetRecommendations')
  async getRecommendations(req: GrpcRecommendationsRequest) {
    const body = {
      listingType: req.listingType || 'rent',
      currency: req.currency || 'UGX',
      propertyTypes: req.propertyTypes,
      budgetMin: numberOrUndefined(req.budgetMin, req.hasBudgetMin),
      budgetMax: numberOrUndefined(req.budgetMax, req.hasBudgetMax),
      bedrooms: numberOrUndefined(req.bedrooms, req.hasBedrooms),
      bathrooms: numberOrUndefined(req.bathrooms, req.hasBathrooms),
      minSizeSqm: numberOrUndefined(req.minSizeSqm, req.hasMinSizeSqm),
      location: req.location
        ? {
            lat: req.location.hasPoint ? req.location.lat : undefined,
            lon: req.location.hasPoint ? req.location.lon : undefined,
            radiusKm: req.location.hasRadius ? req.location.radiusKm : undefined,
            areas: req.location.areas,
            district: req.location.district,
            city: req.location.city,
            box: req.location.hasBox
              ? {
                  latMin: req.location.latMin,
                  latMax: req.location.latMax,
                  lonMin: req.location.lonMin,
                  lonMax: req.location.lonMax,
                }
              : undefined,
          }
        : undefined,
      amenities: req.amenities,
      mustHaveAmenities: req.mustHaveAmenities,
      weights: weightInput(req.weights),
      minScore: numberOrUndefined(req.minScore, req.hasMinScore),
      limit: numberOrUndefined(req.limit, req.hasLimit),
      offset: numberOrUndefined(req.offset, req.hasOffset),
      query: req.query,
      deviceId: req.deviceId,
      customerId: req.customerId,
      personalize: req.personalize,
      strictPropertyType: req.strictPropertyType,
      strictMinPrice: req.strictMinPrice,
    };

    const parsed = parseRecommendationRequest(body);
    const pref = preferenceFromRequest(parsed);
    const result = await this.matching.recommendEntities(pref, {
      deviceId: req.deviceId || null,
      customerId: req.customerId || null,
      personalize: req.personalize !== false,
      minScore: parsed.minScore,
      limit: parsed.limit,
      offset: parsed.offset,
    });

    return {
      items: result.results.map((item) => this.toMatch(item)),
      meta: {
        candidates: result.page.candidates,
        passedHardFilters: result.page.passedHardFilters,
        returned: result.page.returned,
        minScore: result.page.minScore,
      },
    };
  }

  @GrpcMethod('PropertyService', 'GetAdminRecommendationSettings')
  async getSettings() {
    const settings = await this.settings.getSettings();
    return this.toSettingsResponse(settings);
  }

  @GrpcMethod('PropertyService', 'UpdateAdminRecommendationSettings')
  async updateSettings(req: UpdateAdminRecommendationSettingsRequest) {
    let weights: Record<string, unknown> | undefined;
    if (req.weightsJson) {
      try {
        weights = JSON.parse(req.weightsJson) as Record<string, unknown>;
      } catch {
        weights = undefined;
      }
    }
    const settings = await this.settings.updateSettings({
      weights,
      minScore: req.minScore,
      historyLimit: req.historyLimit,
      enabled: req.enabled,
    });
    return this.toSettingsResponse(settings);
  }

  @GrpcMethod('PropertyService', 'ListRecommendationTemplates')
  async listTemplates(req: { activeOnly?: boolean }) {
    const templates = await this.settings.listTemplates(Boolean(req?.activeOnly));
    return {
      templates: templates.map((template) => ({
        key: template.key,
        name: template.name,
        category: template.category,
        description: template.description,
        active: template.active,
        sortOrder: template.sortOrder,
        payloadJson: template.payloadJson,
      })),
    };
  }

  @GrpcMethod('PropertyService', 'SaveRecommendationTemplate')
  async saveTemplate(req: SaveRecommendationTemplateRequest) {
    if (!req.key) throw new BadRequestException('key is required');
    const template = await this.settings.saveTemplate({ ...req, key: req.key });
    return {
      key: template.key,
      name: template.name,
      category: template.category,
      description: template.description,
      active: template.active,
      sortOrder: template.sortOrder,
      payloadJson: template.payloadJson,
    };
  }

  @GrpcMethod('PropertyService', 'DeleteRecommendationTemplate')
  async deleteTemplate(req: { key?: string }) {
    const affected = await this.settings.deleteTemplate(String(req?.key || ''));
    return { success: affected > 0, message: affected > 0 ? 'Template deleted' : 'Template not found' };
  }

  @GrpcMethod('PropertyService', 'SetRecommendationTemplate')
  async setTemplate(req: { deviceId?: string; customerId?: string; templateKey?: string; source?: string }) {
    const ok = await this.activity.setActiveTemplate(
      req.deviceId || null,
      req.customerId || null,
      req.templateKey || '',
      req.source || 'app',
    );
    return { success: ok, message: ok ? 'Template saved' : 'Missing device or customer' };
  }

  @GrpcMethod('PropertyService', 'GetRecommendationProfile')
  async getProfile(req: { deviceId?: string; customerId?: string }) {
    const settings = await this.settings.getSettings();
    const profile = await this.activity.getTemplate(req.deviceId || null, req.customerId || null);
    const behavioral = await this.activity.buildBehavioralProfile(
      req.deviceId || null,
      req.customerId || null,
      settings.historyLimit,
    );
    const views = await this.activity.getRecentViews(req.deviceId || null, req.customerId || null, settings.historyLimit);
    const searches = await this.activity.getRecentSearches(req.deviceId || null, req.customerId || null, settings.historyLimit);
    return {
      deviceId: req.deviceId || '',
      customerId: req.customerId || '',
      templateKey: this.profileTemplateKey(profile),
      hasHistory: Boolean(behavioral),
      recentRecords: views.length + searches.length,
      effectiveWeights: settings.weights,
      minScore: settings.minScore,
      historyLimit: settings.historyLimit,
    };
  }

  private profileTemplateKey(profile: unknown): string {
    if (!profile) return '';
    const anyProfile = profile as { templateKey?: string };
    return String(anyProfile.templateKey ?? '');
  }

  private toSettingsResponse(settings: Awaited<ReturnType<RecommendationSettingsService['getSettings']>>) {
    return {
      weightsJson: JSON.stringify(settings.weights),
      minScore: settings.minScore,
      historyLimit: settings.historyLimit,
      enabled: settings.enabled,
    };
  }

  private toMatch(item: MatchEntityResult) {
    const breakdown = Object.fromEntries(
      Object.entries(item.breakdown).map(([key, value]) => [key, Math.round((value ?? 0) * 100) / 100]),
    );
    return {
      listingId: item.entity.id,
      score: item.score,
      breakdown,
      reasons: item.reasons,
      listing: this.propertyService.serializeProperty(item.entity, item.entity.postgis_spatial_field ?? null),
    };
  }

}
