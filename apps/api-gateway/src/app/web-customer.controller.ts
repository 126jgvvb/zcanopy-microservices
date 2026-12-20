import { Controller, Logger, Get, Post, Body, Query, Param, UseGuards, Req } from '@nestjs/common';
import { ApiTags, ApiOperation } from '@nestjs/swagger';
import { ProxyService } from './proxy.service';
import { JwtAuthGuard } from './jwt-auth.guard';
import { Public } from './public.decorator';

/** Default escrow window (in days) when the customer does not set one. */
const DEFAULT_ESCROW_DAYS = 3; // 72 hours

@ApiTags('web-customer')
@Controller('web/customer')
@UseGuards(JwtAuthGuard)
export class WebCustomerController {
  private readonly logger = new Logger(WebCustomerController.name);

  constructor(private readonly proxyService: ProxyService) {}

  private async getCustomerId(req: any): Promise<string> {
    let customerId = req.user?.customerId;
    if (!customerId && req.user?.type === 'customer' && req.user?.email) {
      this.logger.warn(`getCustomerId: customerId not in token, fetching from customer service using email=${req.user.email}`);
      try {
        const result = await this.proxyService.forwardToCustomer('GetCustomerIdByEmail', { email: req.user.email });
        customerId = result?.customerId;
        if (customerId) {
          this.logger.log(`getCustomerId: resolved customerId=${customerId} from email`);
        }
      } catch (err) {
        this.logger.error(`getCustomerId: failed to resolve customerId from email: ${(err as Error).message}`);
      }
    }
    if (!customerId) {
      this.logger.warn(`getCustomerId: unable to resolve customerId. req.user=${JSON.stringify(req.user)}`);
    }
    return customerId || '';
  }

  @Get('broker/:brokerCode/properties')
  @ApiOperation({ summary: 'Get broker properties for customer web dashboard' })
  @Public()
  async getBrokerProperties(@Query() query: any, @Param('brokerCode') brokerCode: string, @Req() req: any) {
    const customerId = await this.getCustomerId(req);
    this.logger.log(`Web customer broker properties request for ${brokerCode} customerId=${customerId}`);
    return this.proxyService.forwardToProperty('GetBrokerPropertiesForCustomer', {
      customerId,
      brokerCode,
      page: Number(query.page) || 1,
      limit: Number(query.limit) || 12,
    });
  }

  @Get('search')
  @ApiOperation({ summary: 'Search properties for customer web dashboard' })
  async searchProperties(@Query() query: any, @Req() req: any) {
    const customerId = await this.getCustomerId(req);
    this.logger.log(`Web customer property search request for query=${query.q} customerId=${customerId}`);
    return this.proxyService.forwardToProperty('SearchProperties', {
      query: query.q || '',
      customerId,
      page: Number(query.page) || 1,
      limit: Number(query.limit) || 12,
      location: query.location,
      radius: query.radius ? Number(query.radius) : undefined,
      propertyType: query.propertyType,
      subCounty: query.subCounty,
      district: query.district,
      minPrice: query.minPrice ? Number(query.minPrice) : undefined,
      maxPrice: query.maxPrice ? Number(query.maxPrice) : undefined,
      lat: query.lat ? Number(query.lat) : undefined,
      lng: query.lng ? Number(query.lng) : undefined,
      radiusKm: query.radiusKm ? Number(query.radiusKm) : undefined,
    });
  }

  @Post('search/record')
  @ApiOperation({ summary: 'Record customer search from web dashboard' })
  @Public()
  async recordSearch(@Body() body: any, @Req() req: any) {
    const customerId = await this.getCustomerId(req);
    const sessionId = req.headers['x-session-id'] || req.headers['X-Session-Id'];
    this.logger.log(`Web customer record search request for customer ${customerId || 'anonymous'}, session=${sessionId || 'none'}`);
    return this.proxyService.forwardToProperty('RecordCustomerSearch', {
      ...body,
      customerId: customerId || '',
    });
  }

  @Get('searches')
  @ApiOperation({ summary: 'Get customer searches from web dashboard' })
  async getSearches(@Req() req: any, @Query() query: any) {
    const customerId = await this.getCustomerId(req);
    this.logger.log(`Web customer get searches request for customer ${customerId}`);
    return this.proxyService.forwardToProperty('GetCustomerSearches', {
      sessionToken:"any",
      customerId,
      page: Number(query.page) || 1,
      limit: Number(query.limit) || 10,
    });
  }

  @Post('favorites/toggle')
  @ApiOperation({ summary: 'Toggle favorite from web dashboard' })
  async toggleFavorite(@Body() body: any, @Req() req: any) {
    const customerId = await this.getCustomerId(req);
    this.logger.log(`Web customer toggle favorite request for property ${body.propertyId} customer=${customerId}`);
    return this.proxyService.forwardToProperty('ToggleFavorite', {
      ...body,
      customerId,
    });
  }

  @Get('favorites')
  @ApiOperation({ summary: 'Get customer favorites from web dashboard' })
  async getFavorites(@Req() req: any, @Query() query: any) {
    const customerId = await this.getCustomerId(req);
    this.logger.log(`Web customer get favorites request for customer ${customerId}`);
    return this.proxyService.forwardToProperty('GetCustomerFavorites', {
      customerId,
      page: Number(query.page) || 1,
      limit: Number(query.limit) || 10,
    });
  }

  @Post('comments')
  @ApiOperation({ summary: 'Add property comment from web dashboard' })
  async addComment(@Body() body: any, @Req() req: any) {
    const customerId = await this.getCustomerId(req);
    this.logger.log(`Web customer add comment request for property ${body.propertyId} customer=${customerId}`);
    return this.proxyService.forwardToProperty('AddComment', {
      ...body,
      customerId,
    });
  }

  @Get('properties/:id/comments')
  @ApiOperation({ summary: 'Get property comments from web dashboard' })
  async getComments(@Param('id') propertyId: string, @Query() query: any) {
    this.logger.log(`Web customer get comments request for ${propertyId}`);
    return this.proxyService.forwardToProperty('GetPropertyComments', {
      propertyId,
      page: Number(query.page) || 1,
      limit: Number(query.limit) || 10,
    });
  }

  @Get('bookings')
  @ApiOperation({ summary: 'List customer bookings for web dashboard' })
  async getBookings(@Req() req: any, @Query() query: any) {
    const customerId = await this.getCustomerId(req);
    this.logger.log(`Web customer bookings request for customer=${customerId}`);
    return this.proxyService.forwardToProperty('GetCustomerBookings', {
      customerId,
      // Lets the property service recover bookings written before the
      // customerId claim was present on the token.
      customerEmail: req?.user?.email || undefined,
      page: Number(query.page) || 1,
      limit: Number(query.limit) || 20,
    });
  }

  @Post('properties/access-payment')
  @ApiOperation({ summary: 'Initiate payment for property access from web dashboard (creates booking + viewer record with transaction code)' })
  async initiatePropertyAccessPayment(@Req() req: any, @Body() body: any) {
    const customerId = await this.getCustomerId(req);
    this.logger.log(`Web customer initiate property access payment customerId=${customerId} brokerCode=${body.brokerCode}`);
    return this.proxyService.forwardToProperty('CreateCustomerBooking', {
      customerId,
      propertyId: body.propertyId,
      customerName: body.customerName,
      customerPhone: body.customerPhone,
      customerEmail: body.customerEmail,
      date: body.date || new Date().toISOString(),
      amount: body.amount,
      reason: body.reason || 'property_access',
      status: body.status || 'pending',
    });
  }

  @Post('bookings')
  @ApiOperation({ summary: 'Create booking from customer web dashboard' })
  async createBooking(@Req() req: any, @Body() body: any) {
    const customerId = await this.getCustomerId(req);
    this.logger.log(`Web customer create booking request customerId=${customerId}`);
    return this.proxyService.forwardToProperty('CreateCustomerBooking', {
      customerId,
      propertyId: body.propertyId,
      customerName: body.customerName,
      customerPhone: body.customerPhone,
      customerEmail: body.customerEmail,
      date: body.date,
      amount: body.amount,
      reason: body.reason,
      status: body.status || 'pending',
    });
  }

  @Post('bookings/retrieve-by-code')
  @ApiOperation({ summary: 'Retrieve booking by 6-digit booking code and phone number' })
  async retrieveBookingByCode(@Body() body: any) {
    this.logger.log(`Web customer retrieve booking by code request code=${body.bookingCode} phone=${body.customerPhone}`);
    return this.proxyService.forwardToProperty('GetBookingByBookingCode', {
      bookingCode: body.bookingCode,
      customerPhone: body.customerPhone,
    });
  }

  @Post('bookings/:bookingCode/escrow')
  @ApiOperation({ summary: 'Update the escrow countdown settings for a customer booking' })
  async setBookingEscrow(@Param('bookingCode') bookingCode: string, @Req() req: any, @Body() body: any) {
    const customerId = await this.getCustomerId(req);
    const reset = body?.reset === true;
    this.logger.log(`Web customer set booking escrow customerId=${customerId} bookingCode=${bookingCode} days=${body?.escrowDays} minutes=${body?.escrowMinutes} enabled=${body?.escrowEnabled} reset=${reset}`);
    return this.proxyService.forwardToProperty('SetBookingEscrow', {
      bookingCode,
      customerId,
      customerPhone: body?.customerPhone,
      customerEmail: req?.user?.email || undefined,
      escrowDays: reset ? DEFAULT_ESCROW_DAYS : Number(body?.escrowDays) || DEFAULT_ESCROW_DAYS,
      escrowMinutes: reset ? 0 : Number(body?.escrowMinutes) || 0,
      escrowEnabled: reset ? true : body?.escrowEnabled !== false,
      reset,
    });
  }

  @Post('bookings/:bookingCode/release')
  @ApiOperation({ summary: 'Approve a booking and release the held (escrow) funds to the broker' })
  async releaseBookingFunds(@Param('bookingCode') bookingCode: string, @Req() req: any, @Body() body: any) {
    const customerId = await this.getCustomerId(req);
    this.logger.log(`Web customer release booking funds customerId=${customerId} bookingCode=${bookingCode}`);
    return this.proxyService.forwardToProperty('ReleaseBookingFunds', {
      bookingCode,
      customerId,
      customerPhone: body?.customerPhone,
      customerEmail: req?.user?.email || undefined,
    });
  }

  @Post('bookings/:bookingCode/refund')
  @ApiOperation({ summary: 'Refuse & cancel a booking and refund the held (escrow) funds to the customer now' })
  async refuseBookingFunds(@Param('bookingCode') bookingCode: string, @Req() req: any, @Body() body: any) {
    const customerId = await this.getCustomerId(req);
    this.logger.log(`Web customer refuse booking funds customerId=${customerId} bookingCode=${bookingCode}`);
    return this.proxyService.forwardToProperty('RefuseBookingFunds', {
      bookingCode,
      customerId,
      customerPhone: body?.customerPhone,
      customerEmail: req?.user?.email || undefined,
      reason: body?.reason,
    });
  }

  @Get('profile')
  @ApiOperation({ summary: 'Get customer profile for web dashboard' })
  async getProfile(@Req() req: any) {
    this.logger.log(`Web customer profile request - req.user: ${JSON.stringify(req.user)}`);
    const customerId = await this.getCustomerId(req);
    this.logger.log(`Web customer profile request for user ${customerId}`);
    return this.proxyService.forwardToCustomer('GetProfile', { customerId });
  }
}