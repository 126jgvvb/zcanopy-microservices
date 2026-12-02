import { Controller, Logger, Get, Post, Put, Body, Query, Param, UseGuards, Req, BadRequestException, UnauthorizedException } from '@nestjs/common';
import { ApiTags, ApiOperation } from '@nestjs/swagger';
import { HttpService } from '@nestjs/axios';
import { JwtService } from '@nestjs/jwt';
import { randomUUID } from 'crypto';
import { lastValueFrom } from 'rxjs';
import { timeout } from 'rxjs/operators';
import { ProxyService } from './proxy.service';
import { JwtAuthGuard } from './jwt-auth.guard';
import { Public } from './public.decorator';

@ApiTags('web-customer')
@Controller('web/customer')
@UseGuards(JwtAuthGuard)
export class CustomerWebController {
  private readonly logger = new Logger(CustomerWebController.name);

  constructor(
    private readonly proxyService: ProxyService,
    private readonly httpService: HttpService,
    private readonly jwtService: JwtService,
  ) {}

  private getCustomerId(req: any): string {
    return req.user?.customerId;
  }

  @Post('broker-upgrade/otp/send')
  @ApiOperation({ summary: 'Send an upgrade verification code to the customer email and phone' })
  async sendBrokerUpgradeOtp(@Req() req: any, @Body() body: any) {
    const customerId = this.getCustomerId(req);
    if (!customerId) {
      throw new UnauthorizedException('Customer session required');
    }

    const email = body.email || req.user?.email;
    const phoneNumber = body.phoneNumber || req.user?.phoneNumber;
    if (!email || !phoneNumber) {
      throw new BadRequestException('email and phoneNumber are required');
    }

    return this.proxyService.forwardToBroker('SendCustomerUpgradeOtp', {
      customerId,
      email,
      phoneNumber,
    });
  }

  @Post('broker-upgrade/otp/verify')
  @ApiOperation({ summary: 'Verify the upgrade verification code' })
  async verifyBrokerUpgradeOtp(@Req() req: any, @Body() body: any) {
    const customerId = this.getCustomerId(req);
    if (!customerId) {
      throw new UnauthorizedException('Customer session required');
    }

    const email = body.email || req.user?.email;
    const phoneNumber = body.phoneNumber || req.user?.phoneNumber;
    const otp = body.otp;
    if (!email || !phoneNumber || !otp) {
      throw new BadRequestException('email, phoneNumber and otp are required');
    }

    return this.proxyService.forwardToBroker('VerifyCustomerUpgradeOtp', {
      customerId,
      email,
      phoneNumber,
      otp,
    });
  }

  @Post('broker-session')
  @ApiOperation({ summary: 'Refresh broker identity/tokens for an upgraded customer' })
  async brokerSession(@Req() req: any, @Body() body: any) {
    const customerId = this.getCustomerId(req);
    if (!customerId) {
      throw new UnauthorizedException('Customer session required');
    }

    const lookup: any = await this.proxyService.forwardToBroker('GetBrokerByCustomerId', { customerId });
    if (!lookup?.success || !lookup?.broker) {
      return { success: false, isBroker: false, message: lookup?.message || 'No broker account' };
    }

    const broker = lookup.broker;
    const deviceId = body.deviceId || req.headers?.['x-device-id'];

    let sessionToken = '';
    let sessionId = '';
    let expiresAt = '';
    let ttlSeconds = 0;

    if (deviceId) {
      const session: any = await this.proxyService.forwardToAuth('IssueBrokerSession', {
        brokerCode: broker.brokerCode,
        deviceId,
      });
      sessionToken = session?.sessionToken || '';
      sessionId = session?.sessionId || '';
      expiresAt = session?.expiresAt || '';
      ttlSeconds = session?.ttlSeconds || 0;
    }

    const tokenResult: any = await this.proxyService.forwardToAuth('IssueBrokerToken', {
      id: broker.id,
      email: broker.email,
      username: broker.username,
      brokerCode: broker.brokerCode,
      customerId,
    });

    const brokerIdentity = {
      sub: broker.id,
      email: broker.email,
      role: 'broker',
      username: broker.username,
      brokerCode: broker.brokerCode,
      customerId,
    };
    const token = this.jwtService.sign(brokerIdentity, { expiresIn: '7d' });
    const handoffToken = this.jwtService.sign(
      { ...brokerIdentity, purpose: 'broker-handoff', jti: randomUUID() },
      { expiresIn: '10m' },
    );

    return {
      success: true,
      isBroker: true,
      broker,
      brokerCode: broker.brokerCode,
      customerId,
      token,
      handoffToken,
      accessToken: tokenResult?.accessToken,
      refreshToken: tokenResult?.refreshToken,
      role: tokenResult?.role,
      type: tokenResult?.type,
      sessionToken,
      sessionId,
      deviceId,
      expiresAt,
      ttlSeconds,
    };
  }

  @Post('broker-upgrade')
  @ApiOperation({ summary: 'Upgrade the authenticated customer account to a broker account' })
  async brokerUpgrade(@Req() req: any, @Body() body: any) {
    const customerId = this.getCustomerId(req);
    if (!customerId) {
      throw new UnauthorizedException('Customer session required');
    }

    const email = body.email || req.user?.email;
    const fullName = body.fullName || req.user?.name || req.user?.username;
    const phoneNumber = body.phoneNumber || req.user?.phoneNumber;
    const deviceId = body.deviceId || req.headers?.['x-device-id'];

    if (!fullName || !email || !phoneNumber) {
      throw new BadRequestException('fullName, email and phoneNumber are required');
    }

    const brokerResult: any = await this.proxyService.forwardToBroker('UpgradeCustomerToBroker', {
      customerId,
      fullName,
      email,
      phoneNumber,
      brokerBrandName: body.brokerBrandName,
      idFrontUrl: body.idFrontUrl,
      idBackUrl: body.idBackUrl,
      legalName: body.legalName,
      idNumber: body.idNumber,
      deviceId,
      otp: body.otp,
    });

    if (!brokerResult?.success) {
      throw new BadRequestException(brokerResult?.message || 'Broker upgrade failed');
    }

    let sessionToken = brokerResult.sessionToken;
    let sessionId = brokerResult.sessionId;
    let expiresAt = brokerResult.expiresAt;
    let ttlSeconds = brokerResult.ttlSeconds;

    if (deviceId && !sessionToken) {
      const session: any = await this.proxyService.forwardToAuth('IssueBrokerSession', {
        brokerCode: brokerResult.brokerCode,
        deviceId,
      });
      sessionToken = session?.sessionToken;
      sessionId = session?.sessionId;
      expiresAt = session?.expiresAt;
      ttlSeconds = session?.ttlSeconds;
    }

    const tokenResult: any = await this.proxyService.forwardToAuth('IssueBrokerToken', {
      id: brokerResult.id,
      email: brokerResult.email,
      username: brokerResult.username,
      brokerCode: brokerResult.brokerCode,
      customerId,
    });

    // The broker dashboard lives on a different origin, so its localStorage is
    // not shared with the storefront. Issue a short-lived, purpose-bound token
    // that the dashboard can exchange for its normal 7-day web session.
    const brokerIdentity = {
      sub: brokerResult.id,
      email: brokerResult.email,
      role: 'broker',
      username: brokerResult.username,
      brokerCode: brokerResult.brokerCode,
      customerId,
    };
    const token = this.jwtService.sign(brokerIdentity, { expiresIn: '7d' });
    const handoffToken = this.jwtService.sign(
      { ...brokerIdentity, purpose: 'broker-handoff', jti: randomUUID() },
      { expiresIn: '10m' },
    );

    return {
      success: true,
      message: brokerResult.message || 'Broker account created',
      broker: brokerResult.broker,
      brokerCode: brokerResult.brokerCode,
      customerId,
      alreadyUpgraded: !!brokerResult.alreadyUpgraded,
      // `token` is what the broker dashboard stores; `handoffToken` is only
      // passed in the URL hash and exchanged at /web/auth/broker/handoff.
      token,
      handoffToken,
      accessToken: tokenResult?.accessToken,
      refreshToken: tokenResult?.refreshToken,
      role: tokenResult?.role,
      type: tokenResult?.type,
      sessionToken,
      sessionId,
      deviceId: brokerResult.deviceId || deviceId,
      expiresAt,
      ttlSeconds,
    };
  }

  @Get('broker/:brokerCode/summary')
  @Public()
  @ApiOperation({ summary: 'Get public, non-contact broker summary' })
  async brokerSummary(@Param('brokerCode') brokerCode: string) {
    const result: any = await this.proxyService.forwardToBroker('GetBrokerByCode', { brokerCode });
    const broker = result?.broker ?? result;
    if (!broker || typeof broker !== 'object') return { broker: null };

    const rawVerified = broker.isVerified ?? broker.verified ?? broker.isVerifiedBroker;
    const isVerified = rawVerified === true ||
      rawVerified === 1 ||
      rawVerified === 'true' ||
      rawVerified === '1' ||
      rawVerified === 'approved';

    return {
      broker: {
        createdAt: broker.createdAt ?? broker.created_at ?? null,
        isVerified,
      },
    };
  }

  @Post('register')
  @Public()
  @ApiOperation({ summary: 'Register customer with email and password from web dashboard' })
  async register(@Body() body: any) {
    this.logger.log(`Web customer register request for email=${body.email}`);
    return this.proxyService.forwardToCustomer('RegisterCustomer', body);
  }

  @Post('login')
  @Public()
  @ApiOperation({ summary: 'Login customer with email and password from web dashboard' })
  async login(@Body() body: any) {
    this.logger.log(`Web customer login request for email=${body.email}`);
    return this.proxyService.forwardToCustomer('LoginCustomer', body);
  }

  @Post('login/google')
  @Public()
  @ApiOperation({ summary: 'Login customer with Google from web dashboard' })
  async loginGoogle(@Body() body: any) {
    this.logger.log(`Web customer Google login request for googleId=${body.googleId}`);
    return this.proxyService.forwardToCustomer('LoginCustomerGoogle', body);
  }

  @Post('confirm-otp')
  @Public()
  @ApiOperation({ summary: 'Confirm OTP from web dashboard' })
  async confirmOtp(@Body() body: any) {
    this.logger.log(`Web customer confirm OTP request for email=${body.email}`);
    return this.proxyService.forwardToCustomer('ConfirmOtp', body);
  }

  @Put('profile/phone')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Update customer phone number from web dashboard' })
  async updatePhone(@Req() req: any, @Body() body: any) {
    const customerId = this.getCustomerId(req);
    this.logger.log(`Web customer update phone request for user=${customerId}`);
    return this.proxyService.forwardToCustomer('UpdatePhoneNumber', { customerId, phoneNumber: body.phoneNumber });
  }

  @Get('video-tours')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Get video tours from web dashboard' })
  async videoTours(@Query() query: any, @Req() req: any) {
    const customerId = this.getCustomerId(req);
    this.logger.log(`Web customer video tours request customerId=${customerId}`);
    return this.proxyService.forwardToProperty('GetCustomerProperties', {
      customerId,
      page: Number(query.page) || 1,
      limit: Math.min(Number(query.limit) || 12, 12),
      lat: query.lat ? Number(query.lat) : undefined,
      lng: query.lng ? Number(query.lng) : undefined,
      radiusKm: query.radiusKm ? Number(query.radiusKm) : undefined,
      propertyType: query.propertyType,
      listingKind: query.listingKind,
      hasVideoTour: query.hasVideoTour === true || query.hasVideoTour === 'true' ? true : undefined,
    });
  }

  @Get('all-properties')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Get all properties from web dashboard' })
  async allProperties(@Query() query: any, @Req() req: any) {
    const customerId = this.getCustomerId(req);
    this.logger.log(`Web customer all properties request customerId=${customerId}`);
    return this.proxyService.forwardToProperty('GetCustomerProperties', {
      customerId,
      page: Number(query.page) || 1,
      limit: Math.min(Number(query.limit) || 12, 12),
      lat: query.lat ? Number(query.lat) : undefined,
      lng: query.lng ? Number(query.lng) : undefined,
      radiusKm: query.radiusKm ? Number(query.radiusKm) : undefined,
      propertyType: query.propertyType,
      listingKind: query.listingKind,
      hasVideoTour: query.hasVideoTour === true || query.hasVideoTour === 'true' ? true : undefined,
    });
  }

  @Get('explorer')
  @ApiOperation({ summary: 'Get explorer properties from web dashboard' })
  async explorer(@Query() query: any, @Req() req: any) {
    const sessionToken = req?.headers?.['x-session-id'] || req?.session?.sessionId || 'public-web';
    this.logger.log(`Web customer explorer request sessionToken=${sessionToken}`);
    return this.proxyService.forwardToProperty('GetCustomerProperties', {
      sessionToken,
      page: Number(query.page) || 1,
      limit: Math.min(Number(query.limit) || 12, 12),
      propertyType: query.propertyType,
      listingKind: query.listingKind,
      hasVideoTour: query.hasVideoTour === true || query.hasVideoTour === 'true' ? true : undefined,
      location: query.location,
      brokerCode: query.brokerCode,
      brokerBrandName: query.brokerBrandName,
      subCounty: query.subCounty,
      district: query.district,
      minPrice: query.minPrice ? Number(query.minPrice) : undefined,
      maxPrice: query.maxPrice ? Number(query.maxPrice) : undefined,
      fromDate: query.fromDate,
      toDate: query.toDate,
    });
  }

  @Get('properties')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Get property details from web dashboard' })
  async getPropertyDetails(@Query() query: any, @Req() req: any) {
    const customerId = this.getCustomerId(req);
    this.logger.log(`Web customer property details request for ${query.propertyId} customerId=${customerId}`);
    return this.proxyService.forwardToProperty('GetPropertyDetailsForCustomer', {
      customerId,
      propertyId: query.propertyId,
    });
  }

  @Get('properties/similar')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Get similar properties from web dashboard' })
  async getSimilarProperties(@Query() query: any, @Req() req: any) {
    const customerId = this.getCustomerId(req);
    this.logger.log(`Web customer similar properties request for ${query.propertyId} customerId=${customerId}`);
    return this.proxyService.forwardToProperty('GetSimilarProperties', {
      customerId,
      propertyId: query.propertyId,
      limit: Number(query.limit) || 10,
    });
  }

  @Get('transactions')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Get customer transactions from web dashboard' })
  async getTransactions(@Req() req: any, @Query() query: any) {
    const customerId = this.getCustomerId(req);
    this.logger.log(`[Gateway] getTransactions customerId=${customerId} page=${query.page} limit=${query.limit}`);
    const result = await this.proxyService.forwardToCustomer('GetTransactions', {
      customerId,
      page: Number(query.page) || 1,
      limit: Math.min(Number(query.limit) || 10, 50),
    });
    this.logger.log(`[Gateway] getTransactions response received for customerId=${customerId}`);
    return result;
  }

  @Get('invoices')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Get customer invoices from web dashboard' })
  async getInvoices(@Req() req: any, @Query() query: any) {
    const customerId = this.getCustomerId(req);
    this.logger.log(`[Gateway] getInvoices customerId=${customerId} page=${query.page} limit=${query.limit}`);
    const result = await this.proxyService.forwardToCustomer('GetTransactions', {
      customerId,
      page: Number(query.page) || 1,
      limit: Math.min(Number(query.limit) || 10, 50),
    });
    this.logger.log(`[Gateway] getInvoices response received for customerId=${customerId}`);
    return result;
  }

  @Get('messages')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Get customer messages from web dashboard' })
  async getMessages(@Req() req: any, @Query() query: any) {
    const customerId = this.getCustomerId(req);
    this.logger.log(`[Gateway] getMessages customerId=${customerId} page=${query.page} limit=${query.limit}`);
    const result = await this.proxyService.forwardToCustomer('GetMessages', {
      customerId,
      page: Number(query.page) || 1,
      limit: Math.min(Number(query.limit) || 10, 50),
    });
    this.logger.log(`[Gateway] getMessages response received for customerId=${customerId}`);
    return result;
  }

  @Post('messages')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Send a message to the ZCanopy team from the customer dashboard' })
  async sendMessage(@Req() req: any, @Body() body: any) {
    const customerId = this.getCustomerId(req);
    const email = (req.user?.email || body?.email || '').trim();
    const subject = (body?.subject || '').trim();
    const text = (body?.body || '').trim();

    if (!subject) {
      return { success: false, message: 'Please add a subject so the team knows what your message is about.' };
    }
    if (!text) {
      return { success: false, message: 'Please write your message before sending it.' };
    }
    if (!email) {
      return { success: false, message: 'We could not find the email address on your account.' };
    }

    this.logger.log(`Web customer send message customerId=${customerId} subject=${subject}`);

    // The customer's own copy, so the message shows up in their message thread.
    const stored = await this.proxyService.forwardToCustomer('SendMessage', {
      customerId,
      subject,
      body: text,
      email,
    });

    // And the admin's support queue. A failure here must not lose the message:
    // the customer already has their copy, so log it and carry on.
    try {
      const notificationUrl = process.env.NOTIFICATION_SERVICE_URL || 'http://localhost:3001';
      await lastValueFrom(
        this.httpService
          .post(`${notificationUrl}/api/support-messages`, {
            customerEmail: email,
            subject,
            textContent: text,
            recipientInbox: 'support@zcanopy.com',
          })
          .pipe(timeout(5000)),
      );
      this.logger.log(`Queued customer message from ${email} for the admin support inbox`);
    } catch (err) {
      this.logger.warn(`Failed to queue customer message for the admin: ${(err as Error).message}`);
    }

    return stored;
  }

  @Post('transactions/initiate')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Initiate transaction from web dashboard' })
  async initiateTransaction(@Req() req: any, @Body() body: any) {
    const customerId = this.getCustomerId(req);
    this.logger.log(`Web customer initiate transaction request customerId=${customerId}`);
    return this.proxyService.forwardToProperty('CreateCustomerBooking', {
      customerId,
      propertyId: body.propertyId || '',
      customerName: body.customerName || '',
      customerPhone: body.phoneNumber,
      customerEmail: body.email,
      date: new Date().toISOString(),
      amount: Number(body.amount) || 0,
      reason: body.reason || 'property_access',
      status: 'pending',
    });
  }

  @Get('profile')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Get customer profile from web dashboard' })
  async getProfile(@Req() req: any) {
    const customerId = this.getCustomerId(req);
    this.logger.log(`Web customer profile request for user=${customerId}`);
    return this.proxyService.forwardToCustomer('GetProfile', { customerId });
  }

  @Get('wallet')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Get customer wallet balance from web dashboard' })
  async getWallet(@Req() req: any) {
    const customerId = this.getCustomerId(req);
    this.logger.log(`Web customer wallet request for user=${customerId}`);
    return this.proxyService.forwardToCustomer('GetWalletBalance', { customerId });
  }

  @Post('logout')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Logout customer from web dashboard' })
  async logout(@Req() req: any) {
    const customerId = this.getCustomerId(req);
    this.logger.log(`Web customer logout request for user=${customerId}`);
    return this.proxyService.forwardToCustomer('Logout', { customerId });
  }

  @Post('unsubscribe')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Unsubscribe customer from web dashboard' })
  async unsubscribe(@Req() req: any) {
    const customerId = this.getCustomerId(req);
    this.logger.log(`Web customer unsubscribe request for user=${customerId}`);
    return this.proxyService.forwardToCustomer('Unsubscribe', { customerId });
  }

  @Get('search')
  @ApiOperation({ summary: 'Search properties from web dashboard' })
  async search(@Query() query: any, @Req() req: any) {
    const customerId = this.getCustomerId(req);
    this.logger.log(`Web customer search request customerId=${customerId}`);
    return this.proxyService.forwardToCustomer('Search', {
      customerId,
      query: query.query || '',
      page: Number(query.page) || 1,
      limit: Number(query.limit) || 12,
      location: query.location || '',
      radius: query.radius ? Number(query.radius) : undefined,
      propertyType: query.propertyType || '',
      subCounty: query.subCounty || '',
      district: query.district || '',
      minPrice: query.minPrice ? Number(query.minPrice) : undefined,
      maxPrice: query.maxPrice ? Number(query.maxPrice) : undefined,
      lat: query.lat ? Number(query.lat) : undefined,
      lng: query.lng ? Number(query.lng) : undefined,
      radiusKm: query.radiusKm ? Number(query.radiusKm) : undefined,
    });
  }

  @Post('search/record')
  @ApiOperation({ summary: 'Record customer search from web dashboard' })
  async recordSearch(@Body() body: any, @Req() req: any) {
    const customerId = this.getCustomerId(req);
    this.logger.log(`Web customer record search request for customer=${customerId}`);
    return this.proxyService.forwardToProperty('RecordCustomerSearch', {
      customerId,
      query: body.query || '',
      location: body.location || '',
      radius: Number(body.radius) || 0,
      propertyType: body.propertyType || '',
      filters: {},
      resultPropertyIds: body.resultPropertyIds || [],
      resultCount: Number(body.resultCount) || 0,
      minPrice: Number(body.minPrice) || 0,
      maxPrice: Number(body.maxPrice) || 0,
      subCounty: body.subCounty || '',
      district: body.district || '',
    });
  }

  @Get('searches')
  @ApiOperation({ summary: 'Get customer searches from web dashboard' })
  async getSearches(@Req() req: any, @Query() query: any) {
    const customerId = this.getCustomerId(req);
    this.logger.log(`Web customer get searches request customerId=${customerId}`);
    return this.proxyService.forwardToProperty('GetCustomerSearches', {
      customerId,
      page: Number(query.page) || 1,
      limit: Math.min(Number(query.limit) || 10, 50),
    });
  }

  @Get('notifications')
  @ApiOperation({ summary: 'Get customer notifications from web dashboard' })
  async getNotifications(@Req() req: any, @Query() query: any) {
    const customerId = this.getCustomerId(req);
    this.logger.log(`[Gateway] getNotifications customerId=${customerId} page=${query.page} limit=${query.limit}`);
    const result = await this.proxyService.forwardToCustomer('GetNotifications', {
      customerId,
      page: Number(query.page) || 1,
      limit: Math.min(Number(query.limit) || 20, 50),
    });
    this.logger.log(`[Gateway] getNotifications response received for customerId=${customerId}`);
    return result;
  }
}