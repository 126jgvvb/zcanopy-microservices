import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ProxyService } from './proxy.service';

function num(value: unknown): number | undefined {
  if (value == null || value === '') return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

export function normalizeRecommendationBody(body: any) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return {};

  const locationRaw = body.location;
  const location = locationRaw && typeof locationRaw === 'object' ? locationRaw : {};
  const lat = num(location.lat);
  const lon = num(location.lon ?? location.lng);
  const radiusKm = num(location.radiusKm ?? location.radius);
  const box = location.box && typeof location.box === 'object' ? location.box : location;
  const latMin = num(box.latMin);
  const latMax = num(box.latMax);
  const lonMin = num(box.lonMin);
  const lonMax = num(box.lonMax);
  const hasBox = latMin != null && latMax != null && lonMin != null && lonMax != null;

  return {
    ...body,
    listingType: body.listingType ?? body.listingKind,
    currency: body.currency || 'UGX',
    limit: num(body.limit),
    offset: num(body.offset),
    minScore: num(body.minScore),
    budgetMin: num(body.budgetMin ?? body.minPrice),
    budgetMax: num(body.budgetMax ?? body.maxPrice),
    bedrooms: num(body.bedrooms),
    bathrooms: num(body.bathrooms),
    minSizeSqm: num(body.minSizeSqm ?? body.sizeSqm),
    personalize: body.personalize !== false,
    strictPropertyType: body.strictPropertyType !== false,
    strictMinPrice: body.strictMinPrice !== false,
    location: locationRaw
      ? {
          lat,
          lon,
          hasPoint: Boolean(location.hasPoint ?? (lat != null && lon != null)),
          radiusKm,
          hasRadius: Boolean(location.hasRadius ?? radiusKm != null),
          areas: Array.isArray(location.areas) ? location.areas.map(String) : undefined,
          district: location.district,
          city: location.city,
          hasBox,
          latMin: hasBox ? latMin : undefined,
          latMax: hasBox ? latMax : undefined,
          lonMin: hasBox ? lonMin : undefined,
          lonMax: hasBox ? lonMax : undefined,
        }
      : undefined,
    hasBudgetMin: body.hasBudgetMin ?? num(body.budgetMin ?? body.minPrice) != null,
    hasBudgetMax: body.hasBudgetMax ?? num(body.budgetMax ?? body.maxPrice) != null,
    hasBedrooms: body.hasBedrooms ?? num(body.bedrooms) != null,
    hasBathrooms: body.hasBathrooms ?? num(body.bathrooms) != null,
    hasMinSizeSqm: body.hasMinSizeSqm ?? num(body.minSizeSqm ?? body.sizeSqm) != null,
    hasLimit: body.hasLimit ?? num(body.limit) != null,
    hasOffset: body.hasOffset ?? num(body.offset) != null,
    hasMinScore: body.hasMinScore ?? num(body.minScore) != null,
  };
}

@Controller()
@ApiTags('matching')
export class RecommendationController {
  constructor(private readonly proxyService: ProxyService) {}

  @Post('recommendations')
  @ApiOperation({ summary: 'Get personalized property recommendations' })
  async recommend(@Body() body: any) {
    return this.proxyService.forwardToProperty('GetRecommendations', normalizeRecommendationBody(body));
  }

  @Post('recommendations/template')
  @ApiOperation({ summary: 'Select an onboarding recommendation template for a device or customer' })
  async selectTemplate(@Body() body: any) {
    return this.proxyService.forwardToProperty('SetRecommendationTemplate', {
      deviceId: body?.deviceId,
      customerId: body?.customerId,
      templateKey: body?.templateKey ?? body?.key,
      source: body?.source ?? 'onboarding',
    });
  }

  @Get('recommendations/templates')
  @ApiOperation({ summary: 'List active onboarding recommendation templates' })
  async listTemplates() {
    return this.proxyService.forwardToProperty('ListRecommendationTemplates', { activeOnly: true });
  }

  @Get('recommendations/profile')
  @ApiOperation({ summary: 'Get recommendation profile for a device or customer' })
  async profile(@Query() query: any) {
    return this.proxyService.forwardToProperty('GetRecommendationProfile', {
      deviceId: query.deviceId,
      customerId: query.customerId,
    });
  }

  @Get('listings/:id/similar')
  @ApiOperation({ summary: 'Get similar listings using the matching engine' })
  async similar(@Param('id') id: string, @Query() query: any) {
    return this.proxyService.forwardToProperty('GetSimilarProperties', {
      propertyId: id,
      customerId: query.customerId,
      deviceId: query.deviceId,
      limit: Number(query.limit) || 6,
      // An absent query parameter must stay absent: coercing it to 0 used to mean
      // "no relevance floor at all" and silently overrode the admin setting.
      minScore: num(query.minScore),
      // Presence flag so an explicit minScore=0 ("no floor") survives the
      // proto3 zero-value collapse instead of reverting to the admin default.
      hasMinScore: num(query.minScore) != null,
    });
  }
}
