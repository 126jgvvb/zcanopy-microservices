import { Body, Controller, Delete, Get, Logger, Param, Post, Put, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ProxyService } from './proxy.service';
import { JwtAuthGuard } from './jwt-auth.guard';
import { normalizeRecommendationBody } from './recommendation.controller';

@Controller('admin/recommendations')
@ApiTags('admin-recommendations')
@ApiBearerAuth()
export class AdminRecommendationController {
  private readonly logger = new Logger(AdminRecommendationController.name);

  constructor(private readonly proxyService: ProxyService) {}

  @Get('settings')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Get recommendation algorithm settings' })
  async getSettings() {
    return this.proxyService.forwardToProperty('GetAdminRecommendationSettings', {});
  }

  @Put('settings')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Update recommendation weights, minimum score, history limit and alert thresholds' })
  async updateSettings(@Body() body: any) {
    const payload = { ...(body ?? {}) };
    // Accept either an `alerts` object or a pre-serialised alertsJson string.
    if (payload.alerts && typeof payload.alerts === 'object') {
      payload.alertsJson = JSON.stringify(payload.alerts);
      delete payload.alerts;
    }
    return this.proxyService.forwardToProperty('UpdateAdminRecommendationSettings', payload);
  }

  @Get('demand-gaps')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Unmet demand aggregated from scored searches' })
  async demandGaps(@Query() query: any) {
    return this.proxyService.forwardToProperty('GetDemandGaps', {
      page: Number(query.page) || 1,
      limit: Math.min(Number(query.limit) || 20, 100),
      status: query.status || '',
      severity: query.severity || '',
    });
  }

  @Get('opportunity-alerts')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Broker demand alerts already dispatched or queued' })
  async opportunityAlerts(@Query() query: any) {
    return this.proxyService.forwardToProperty('GetOpportunityAlerts', {
      page: Number(query.page) || 1,
      limit: Math.min(Number(query.limit) || 20, 100),
      brokerCode: query.brokerCode || '',
    });
  }

  @Get('match-alerts')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Customer match alerts queue and audit log' })
  async matchAlerts(@Query() query: any) {
    return this.proxyService.forwardToProperty('GetMatchAlerts', {
      identityKey: query.identityKey || '',
      page: Number(query.page) || 1,
      limit: Math.min(Number(query.limit) || 20, 100),
    });
  }

  @Get('sessions')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Browsing sessions with the funnel stage each one reached' })
  async sessions(@Query() query: any) {
    return this.proxyService.forwardToProperty('ListUserSessions', {
      page: Number(query.page) || 1,
      limit: Math.min(Number(query.limit) || 20, 100),
      deviceId: query.deviceId || '',
      customerId: query.customerId || '',
      stage: query.stage || '',
      hasConverted: query.converted === 'true' || query.converted === true,
      converted: query.converted === 'true' || query.converted === true,
    });
  }

  @Get('funnel-summary')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Search -> view -> book funnel conversion counts' })
  async funnelSummary(@Query() query: any) {
    return this.proxyService.forwardToProperty('GetFunnelSummary', {
      withinDays: Math.min(Number(query.withinDays) || 30, 180),
    });
  }

  @Post('notify-customer')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Score and send recommendation alerts to one customer or device now' })
  async notifyCustomer(@Body() body: any) {
    this.logger.log(`Notify customer request customerId=${body?.customerId} deviceId=${body?.deviceId} dryRun=${body?.dryRun}`);
    // Empty string / NaN must NOT reach the service as 0 — proto3 has no
    // presence here, so an unset floor is forwarded as undefined and the
    // property service falls back to the saved alerts.matchMinScore setting.
    const rawMinScore = body?.minScore;
    const minScore = Number(rawMinScore);
    return this.proxyService.forwardToProperty('TriggerCustomerMatchAlerts', {
      customerId: body?.customerId || '',
      deviceId: body?.deviceId || '',
      limit: Math.min(Number(body?.limit) || 3, 10),
      minScore:
        rawMinScore != null && rawMinScore !== '' && Number.isFinite(minScore)
          ? Math.min(Math.max(minScore, 0), 100)
          : undefined,
      dryRun: Boolean(body?.dryRun),
    });
  }

  @Post('notify-brokers')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Send anonymous demand alerts to a broker or across the alertable gaps' })
  async notifyBrokers(@Body() body: any) {
    this.logger.log(`Notify brokers request brokerCode=${body?.brokerCode} gapId=${body?.gapId} dryRun=${body?.dryRun}`);
    return this.proxyService.forwardToProperty('TriggerBrokerDemandAlerts', {
      brokerCode: body?.brokerCode || '',
      gapId: body?.gapId ? Number(body.gapId) : undefined,
      limit: Math.min(Number(body?.limit) || 5, 20),
      dryRun: Boolean(body?.dryRun),
    });
  }

  @Post('run-pipeline')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Run the score audit / demand gap / alert pipeline now' })
  async runPipeline(@Body() body: any) {
    return this.proxyService.forwardToProperty('RunOpportunityPipeline', { stage: body?.stage || '' });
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
