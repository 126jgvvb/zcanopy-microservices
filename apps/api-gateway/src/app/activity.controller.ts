import { Body, Controller, Get, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ProxyService } from './proxy.service';

@Controller('activity')
@ApiTags('activity')
export class ActivityController {
  constructor(private readonly proxyService: ProxyService) {}

  @Post('viewed')
  @ApiOperation({ summary: 'Record that a user or device viewed a property' })
  async recordView(@Body() body: any) {
    return this.proxyService.forwardToProperty('RecordPropertyView', {
      propertyId: body?.propertyId ?? body?.id,
      deviceId: body?.deviceId,
      customerId: body?.customerId,
      source: body?.source ?? 'mobile',
    });
  }

  @Get('history')
  @ApiOperation({ summary: 'Get recent property views and search/filter history' })
  async history(@Query() query: any) {
    return this.proxyService.forwardToProperty('GetActivityHistory', {
      deviceId: query.deviceId,
      customerId: query.customerId,
      limit: Number(query.limit) || 12,
      kind: query.kind,
    });
  }

  @Post('link-device')
  @ApiOperation({ summary: 'Attach an anonymous device id to a signed-in account' })
  async link(@Body() body: any) {
    const result = await this.proxyService.forwardToProperty('LinkDeviceToCustomer', {
      deviceId: body?.deviceId,
      customerId: body?.customerId,
    });
    // Claim anything the guest accumulated (pending match alerts) so it is
    // visible in the account after sign-in.
    if (body?.customerId) {
      await this.proxyService
        .forwardToCustomer('ClaimDeviceNotifications', {
          deviceId: body?.deviceId,
          customerId: body?.customerId,
        })
        .catch(() => undefined);
    }
    return result;
  }

  @Post('session/events')
  @ApiOperation({ summary: 'Ingest a batch of funnel events for one session' })
  async recordEvents(@Body() body: any) {
    const events = Array.isArray(body?.events) ? body.events.slice(0, 50) : [];
    return this.proxyService.forwardToProperty('RecordFunnelEvents', {
      deviceId: body?.deviceId,
      customerId: body?.customerId,
      city: body?.city ?? '',
      area: body?.area ?? '',
      templateKey: body?.templateKey ?? '',
      intentJson: body?.intent ? JSON.stringify(body.intent) : '',
      eventsJson: JSON.stringify(events),
    });
  }

  @Get('session/funnel')
  @ApiOperation({ summary: 'Ordered funnel timeline for one session' })
  async sessionFunnel(@Query() query: any) {
    return this.proxyService.forwardToProperty('GetSessionFunnel', { sessionId: query.sessionId });
  }
}
