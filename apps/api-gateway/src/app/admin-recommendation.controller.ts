import { Body, Controller, Delete, Get, Param, Post, Put, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ProxyService } from './proxy.service';
import { JwtAuthGuard } from './jwt-auth.guard';
import { normalizeRecommendationBody } from './recommendation.controller';

@Controller('admin/recommendations')
@ApiTags('admin-recommendations')
@ApiBearerAuth()
export class AdminRecommendationController {
  constructor(private readonly proxyService: ProxyService) {}

  @Get('settings')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Get recommendation algorithm settings' })
  async getSettings() {
    return this.proxyService.forwardToProperty('GetAdminRecommendationSettings', {});
  }

  @Put('settings')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Update recommendation weights, minimum score and history limit' })
  async updateSettings(@Body() body: any) {
    return this.proxyService.forwardToProperty('UpdateAdminRecommendationSettings', body ?? {});
  }

  @Get('templates')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'List recommendation templates' })
  async listTemplates() {
    return this.proxyService.forwardToProperty('ListRecommendationTemplates', { activeOnly: false });
  }

  @Post('templates')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Create or update a recommendation template' })
  async saveTemplate(@Body() body: any) {
    return this.proxyService.forwardToProperty('SaveRecommendationTemplate', body ?? {});
  }

  @Delete('templates/:key')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Delete a recommendation template' })
  async deleteTemplate(@Param('key') key: string) {
    return this.proxyService.forwardToProperty('DeleteRecommendationTemplate', { key });
  }

  @Get('views')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'List recent property view history' })
  async views(@Query() query: any) {
    return this.proxyService.forwardToProperty('GetRecentPropertyViews', {
      page: Number(query.page) || 1,
      limit: Number(query.limit) || 20,
      deviceId: query.deviceId || '',
      customerId: query.customerId || '',
      propertyId: query.propertyId || '',
      source: query.source || '',
    });
  }

  @Get('device-profiles')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'List device recommendation profiles' })
  async deviceProfiles(@Query() query: any) {
    return this.proxyService.forwardToProperty('ListRecommendationProfiles', {
      page: Number(query.page) || 1,
      limit: Number(query.limit) || 20,
      deviceId: query.deviceId || '',
      customerId: query.customerId || '',
      templateKey: query.templateKey || '',
      linkedOnly: query.linkedOnly === true || query.linkedOnly === 'true',
    });
  }

  @Post('simulate')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Simulate recommendation returns for a device/customer/profile' })
  async simulate(@Body() body: any) {
    return this.proxyService.forwardToProperty('GetRecommendations', normalizeRecommendationBody(body));
  }
}
