import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ProxyService } from './proxy.service';

@Controller()
@ApiTags('matching')
export class RecommendationController {
  constructor(private readonly proxyService: ProxyService) {}

  @Post('recommendations')
  @ApiOperation({ summary: 'Get personalized property recommendations' })
  async recommend(@Body() body: any) {
    return this.proxyService.forwardToProperty('GetRecommendations', body ?? {});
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
      minScore: Number(query.minScore) || 0,
    });
  }
}
