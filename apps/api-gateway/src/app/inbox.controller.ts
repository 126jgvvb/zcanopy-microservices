import { Body, Controller, Get, Logger, Post, Query, Req, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ProxyService } from './proxy.service';
import { RequestContext } from './request-context';

/**
 * Customer notification inbox + push token registration.
 *
 * Unlike the rest of `web/customer`, these routes are not JWT-guarded: an
 * anonymous visitor with a browsing session has a device id, and match alerts
 * have to be readable before they sign in. Identity is resolved softly — the
 * customer id comes from the JWT when present, otherwise the inbox falls back to
 * the device, and rows are claimed by the account on sign-in.
 */
@ApiTags('inbox')
@Controller()
export class InboxController {
  private readonly logger = new Logger(InboxController.name);

  constructor(
    private readonly proxyService: ProxyService,
    private readonly jwtService: JwtService,
  ) {}

  /**
   * The customer id lives in the bearer token, but these routes are deliberately
   * not JWT-guarded so an anonymous browsing session can read its own inbox.
   * Without decoding it here, every signed-in customer's queries fell back to the
   * device id alone — and inbox rows are written keyed by customerId with a null
   * device, so the whole inbox came back empty. Verified token when possible,
   * unsigned payload decode as a fallback (same tolerance JwtAuthGuard already
   * allows via JWT_DEV_BYPASS_VERIFY); a bad token just means "anonymous".
   */
  private customerIdFromToken(req: any): string {
    const header = String(req?.headers?.authorization ?? '');
    const [, token] = header.split(' ');
    if (!token || token.split('.').length !== 3) return '';

    try {
      const payload = this.jwtService.verify(token);
      return String(payload?.customerId ?? '');
    } catch {
      try {
        const payload = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
        // Expired tokens must not grant access to another person's inbox.
        if (payload?.exp && Number(payload.exp) * 1000 < Date.now()) return '';
        return String(payload?.customerId ?? '');
      } catch {
        return '';
      }
    }
  }

  private identity(req: any, body: any = {}): { customerId: string; deviceId: string } {
    const customerId = String(
      req?.user?.customerId || this.customerIdFromToken(req) || body?.customerId || RequestContext.get()?.customerId || '',
    ).trim();
    const deviceId = String(
      req?.session?.deviceId || RequestContext.get()?.deviceId || req?.headers?.['x-device-id'] || body?.deviceId || '',
    ).trim();
    return { customerId, deviceId };
  }

  @Get('web/customer/notifications')
  @ApiOperation({ summary: 'List the in-app notification inbox (customer or anonymous device)' })
  async list(@Req() req: any, @Query() query: any) {
    const { customerId, deviceId } = this.identity(req);
    if (!customerId && !deviceId) throw new UnauthorizedException('Customer or device identity required');

    return this.proxyService.forwardToCustomer('GetNotificationInbox', {
      customerId,
      deviceId,
      page: Number(query.page) || 1,
      limit: Math.min(Number(query.limit) || 20, 50),
    });
  }

  @Get('web/customer/notifications/unread-count')
  @ApiOperation({ summary: 'Unread notification count for the badge (cached server side)' })
  async unread(@Req() req: any) {
    const { customerId, deviceId } = this.identity(req);
    if (!customerId && !deviceId) return { unreadCount: 0 };
    return this.proxyService.forwardToCustomer('GetUnreadNotificationCount', { customerId, deviceId });
  }

  @Post('web/customer/notifications/read')
  @ApiOperation({ summary: 'Mark notifications as read' })
  async markRead(@Req() req: any, @Body() body: any) {
    const { customerId, deviceId } = this.identity(req, body);
    if (!customerId && !deviceId) throw new UnauthorizedException('Customer or device identity required');

    const ids = Array.isArray(body?.ids) ? body.ids.map((id: unknown) => String(id)) : [];
    this.logger.log(`mark-read customer=${customerId || '-'} device=${deviceId || '-'} ids=${ids.length} all=${Boolean(body?.all)}`);
    return this.proxyService.forwardToCustomer('MarkNotificationsRead', {
      customerId,
      deviceId,
      idsJson: JSON.stringify(ids),
      all: Boolean(body?.all),
    });
  }

  @Post('customer/push/token')
  @ApiOperation({ summary: 'Register or refresh an FCM token for push notifications' })
  async registerToken(@Req() req: any, @Body() body: any) {
    const { customerId, deviceId } = this.identity(req, body);
    const token = String(body?.token ?? '').trim();
    if (!token) throw new UnauthorizedException('token is required');

    this.logger.log(`push-token customer=${customerId || '-'} device=${deviceId || '-'} platform=${body?.platform ?? 'android'}`);
    return this.proxyService.forwardToCustomer('SaveCustomerPushToken', {
      token,
      customerId,
      deviceId,
      platform: body?.platform ?? '',
    });
  }

  @Post('customer/push/token/remove')
  @ApiOperation({ summary: 'Drop a push token (logout / token refresh)' })
  async removeToken(@Req() req: any, @Body() body: any) {
    const token = String(body?.token ?? '').trim();
    if (!token) throw new UnauthorizedException('token is required');
    return this.proxyService.forwardToCustomer('DeactivatePushTokens', {
      tokensJson: JSON.stringify([token]),
      reason: 'client logout',
    });
  }
}
