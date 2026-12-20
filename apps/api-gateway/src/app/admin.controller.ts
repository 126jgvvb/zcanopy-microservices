import { Controller, Logger, Get, Post, Put, Delete, Body, Param, Query, Req, UseGuards } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
import { ProxyService } from './proxy.service';
import { JwtAuthGuard } from './jwt-auth.guard';

@ApiTags('admin')
@Controller('admin')
@ApiBearerAuth()
export class AdminController {
  private readonly logger = new Logger(AdminController.name);

  constructor(private readonly proxyService: ProxyService) {}

  @Get('commissions')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Get commission rates' })
  async getCommissions() {
    this.logger.log('Get commissions request');
    return this.proxyService.forwardToAdmin('GetCommissions', {});
  }

  @Get('broker-commissions')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Get commission per broker' })
  async getBrokerCommissions() {
    this.logger.log('Get broker commissions request');
    return this.proxyService.forwardToAdmin('GetBrokerCommissions', {});
  }

  @Get('brokers')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Get all brokers' })
  async getAllBrokers(@Query() query: any) {
    this.logger.log(`Get all brokers request: ${JSON.stringify(query)}`);
    return this.proxyService.forwardToAdmin('GetAllBrokers', query);
  }

  @Get('pending/verifications')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Get pending verifications' })
  async getPendingVerifications(@Query() query: any) {
    this.logger.log(`Get pending verifications request: ${JSON.stringify(query)}`);
    return this.proxyService.forwardToAdmin('GetPendingVerifications', query);
  }

  @Get('properties')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Get properties' })
  async getProperties(@Query() query: any) {
    this.logger.log(`Get properties request: ${JSON.stringify(query)}`);
    return this.proxyService.forwardToAdmin('GetProperties', query);
  }

  @Get('properties/:propertyId')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Get a single property by id (admin)' })
  async getProperty(@Param('propertyId') propertyId: string) {
    this.logger.log(`Admin get property request for ${propertyId}`);
    const result = await this.proxyService.forwardToProperty('GetProperties', {
      id: propertyId,
      page: 1,
      limit: 1,
    });
    const property = (result as any)?.properties?.[0] ?? null;
    return { property };
  }

  @Get('recent/signups')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Get recent signups' })
  async getRecentSignups(@Query() query: any) {
    this.logger.log(`Get recent signups request: ${JSON.stringify(query)}`);
    return this.proxyService.forwardToAdmin('GetRecentSignups', query);
  }

  @Get('property/locations')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Get property locations' })
  async getPropertyLocations() {
    this.logger.log('Get property locations request');
    return this.proxyService.forwardToAdmin('GetPropertyLocations', {});
  }

  @Get('admins')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Get all admins' })
  async getAllAdmins() {
    this.logger.log('Get all admins request');
    return this.proxyService.forwardToAdmin('GetAllAdmins', {});
  }

  @Post('admins')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Add admin' })
  async addAdmin(@Body() body: any) {
    this.logger.log(`Add admin request for ${body.email}`);
    return this.proxyService.forwardToAdmin('AddAdmin', body);
  }

  @Delete('admins/:adminId')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Delete admin' })
  async deleteAdmin(@Param('adminId') adminId: string, @Body() body: any) {
    this.logger.log(`Delete admin request for ${adminId}`);
    return this.proxyService.forwardToAdmin('DeleteAdmin', { adminId, ...body });
  }

  @Put('admins/:adminId/freeze')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Freeze/unfreeze admin' })
  async freezeAdmin(@Param('adminId') adminId: string, @Body() body: any) {
    this.logger.log(`Freeze admin request for ${adminId}`);
    return this.proxyService.forwardToAdmin('FreezeAdmin', { adminId, ...body });
  }

  @Get('system/messages')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Get system messages' })
  async getSystemMessages(@Query() query: any) {
    this.logger.log(`Get system messages request: ${JSON.stringify(query)}`);
    return this.proxyService.forwardToAdmin('GetSystemMessages', query);
  }

  @Get('client/messages')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Get client messages' })
  async getClientMessages(@Query() query: any) {
    this.logger.log(`Get client messages request: ${JSON.stringify(query)}`);
    return this.proxyService.forwardToAdmin('GetClientMessages', query);
  }

  @Get('brokers/:brokerId/details')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Get broker details' })
  async getBrokerDetails(@Param('brokerId') brokerId: string) {
    this.logger.log(`Get broker details request for ${brokerId}`);
    return this.proxyService.forwardToAdmin('GetBrokerDetails', { brokerId });
  }

  @Get('brokers/:brokerId/properties')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Get broker properties' })
  async getBrokerProperties(@Param('brokerId') brokerId: string, @Query() query: any) {
    this.logger.log(`Get broker properties request for ${brokerId}`);
    return this.proxyService.forwardToAdmin('GetBrokerProperties', { brokerId, ...query });
  }

  @Get('income/monthly')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Get monthly income' })
  async getMonthlyIncome() {
    this.logger.log('Get monthly income request');
    return this.proxyService.forwardToAdmin('GetMonthlyIncome', {});
  }

  @Get('commission/current')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Get current commission' })
  async getCurrentCommission() {
    this.logger.log('Get current commission request');
    return this.proxyService.forwardToAdmin('GetCurrentCommission', {});
  }

  @Get('transactions')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Get transactions' })
  async getTransactions(@Query() query: any) {
    this.logger.log(`Get transactions request: ${JSON.stringify(query)}`);
    return this.proxyService.forwardToAdmin('GetTransactions', query);
  }

  @Get('logs')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Get logs' })
  async getLogs(@Query() query: any) {
    this.logger.log(`Get logs request: ${JSON.stringify(query)}`);
    return this.proxyService.forwardToAdmin('GetLogs', query);
  }

  @Post('messages/send')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Send message' })
  async sendMessage(@Body() body: any, @Req() req: any) {
    const adminId = req.user?.sub || req.user?.id;
    const adminUsername = req.user?.username || req.user?.email || '';

    if (!adminId) {
      this.logger.warn('sendMessage called without adminId in JWT');
    }
    this.logger.log(`Send message request from admin ${adminId}`);
    return this.proxyService.forwardToAdmin('SendMessage', {
      adminId,
      adminUsername,
      recipientType: body.recipientType,
      recipientPhone: body.recipientPhone,
      recipientEmail: body.recipientEmail,
      recipientName: body.recipientName,
      messageType: body.messageType,
      subject: body.subject,
      body: body.body,
      channel: body.channel,
    });
  }

  @Post('messages/send-to-audience')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Send message to all brokers, all customers, or both — email only. SMS is single-recipient only.' })
  async sendMessageToAudience(@Body() body: any, @Req() req: any) {
    const adminId = req.user?.sub || req.user?.id;
    const adminUsername = req.user?.username || req.user?.email || '';
    const channel = String(body?.channel || 'email').toLowerCase().trim();

    if (!adminId) {
      this.logger.warn('sendMessageToAudience called without adminId in JWT');
    }

    // SMS broadcasts are not allowed: the carrier meters each message, so SMS
    // is only sent to one selected broker or customer at a time via the
    // single-recipient send endpoint.
    if (channel === 'sms') {
      this.logger.warn(`Admin ${adminId} blocked from sending an SMS broadcast`);
      return {
        success: false,
        message: 'SMS can only be sent to a single selected broker or customer. Use email to broadcast to many.',
      };
    }

    this.logger.log(`Send broadcast request from admin ${adminId} to ${body?.audience} via ${channel}`);
    return this.proxyService.forwardToAdmin('SendMessageToAudience', {
      adminId,
      adminUsername,
      audience: body.audience,
      channel,
      subject: body.subject,
      body: body.body,
      messageType: body.messageType,
    });
  }

  @Put('email')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Update admin email' })
  async updateAdminEmail(@Req() req:any,@Body() body: any) {
    const adminId=req.user?.id;
    this.logger.log(`Update admin email request for ${adminId}`);
    return this.proxyService.forwardToAdmin('UpdateAdminEmail', {...body,adminId});
  }

  @Put('sms')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Update admin SMS' })
  async updateAdminSms(@Body() body: any) {
    this.logger.log(`Update admin SMS request for ${body.adminId}`);
    return this.proxyService.forwardToAdmin('UpdateAdminSms', body);
  }

  @Put('admins/:adminId/username')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Update admin username' })
  async updateAdminUsername(@Param('adminId') adminId: string, @Body() body: any) {
    this.logger.log(`Update admin username request for ${adminId}`);
    return this.proxyService.forwardToAdmin('UpdateAdminUsername', { adminId, username: body.username });
  }

  @Get('customers/active-sessions')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Get active customer sessions from Redis' })
  async getActiveCustomerSessions() {
    this.logger.log('Get active customer sessions request');
    return this.proxyService.forwardToAdmin('GetActiveCustomerSessions', {});
  }

  @Get('customers')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Get all registered customers with linked device counts' })
  async getAllCustomers(@Query() query: any) {
    this.logger.log(`Get all customers request: ${JSON.stringify(query)}`);
    const result: any = await this.proxyService.forwardToAdmin('GetAllCustomers', {
      page: Number(query.page) || 1,
      limit: Number(query.limit) || 20,
      isActive: query.isActive !== undefined ? query.isActive === 'true' : undefined,
    });

    const customers = Array.isArray(result?.customers) ? result.customers : [];
    if (!customers.length) return result;

    // Devices live in the property service (device_identities / sessions) and the
    // customer service (push registrations), so the list is merged here rather
    // than making the dashboard fire a request per row.
    try {
      const ids = customers.map((row: any) => String(row.id ?? '')).filter(Boolean);
      const summaries: any = await this.proxyService.forwardToProperty('GetCustomerDeviceSummaries', {
        customerIds: ids,
        customerIdsJson: JSON.stringify(ids),
      });
      const byId = new Map<string, any>(
        (summaries?.summaries ?? []).map((row: any) => [String(row.customerId), row]),
      );
      result.customers = customers.map((row: any) => {
        const summary = byId.get(String(row.id)) ?? {};
        let deviceIds: string[] = [];
        try {
          const parsed = JSON.parse(summary.deviceIdsJson || '[]');
          deviceIds = Array.isArray(parsed) ? parsed.map(String) : [];
        } catch {
          deviceIds = [];
        }
        return {
          ...row,
          deviceIds,
          linkedDeviceCount: Number(summary.linkedDeviceCount ?? 0),
          sessionCount: Number(summary.sessionCount ?? 0),
          searchCount: Number(summary.searchCount ?? 0),
          viewCount: Number(summary.viewCount ?? 0),
          convertedSessions: Number(summary.convertedSessions ?? 0),
          lastActivityAt: summary.lastSeenAt || '',
          pushDeviceCount: Number(row.pushDeviceCount ?? 0),
        };
      });
    } catch (err) {
      // Device analytics are additive: never fail the customer list because the
      // property service was unreachable.
      this.logger.warn(`Customer device merge failed: ${(err as Error).message}`);
    }

    return result;
  }

  @Get('customers/:customerId/activity')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Full activity graph for a customer: devices, sessions, searches, views, funnel events' })
  async customerActivity(@Param('customerId') customerId: string, @Query() query: any) {
    this.logger.log(`Customer activity request for ${customerId}`);
    const graph: any = await this.proxyService.forwardToProperty('GetCustomerActivityGraph', {
      customerId,
      perSection: Math.min(Number(query.perSection) || 120, 400),
      includeEvents: query.includeEvents !== 'false',
    });

    let devices: any[] = [];
    try {
      const registry: any = await this.proxyService.forwardToCustomer('GetCustomerDevices', { customerId });
      devices = registry?.devices ?? [];
    } catch (err) {
      this.logger.warn(`Push device lookup failed for ${customerId}: ${(err as Error).message}`);
    }

    // Attach the push registrations (property owns the ids, customer owns the
    // tokens) so the tree can show which handset is reachable.
    const tokensByDevice = new Map<string, any[]>();
    for (const device of devices) {
      const key = String(device.deviceId ?? 'unattributed');
      tokensByDevice.set(key, [...(tokensByDevice.get(key) ?? []), device]);
    }

    const mergedDevices = (graph?.devices ?? []).map((device: any) => {
      const rows = tokensByDevice.get(String(device.deviceId)) ?? [];
      const platforms = [...new Set(rows.map((row) => String(row.platform ?? 'android')))];
      const active = rows.filter((row) => row.isActive).length;
      return {
        ...device,
        hasPush: active > 0,
        activePushTokens: active,
        pushPlatformsJson: JSON.stringify(platforms),
      };
    });

    return {
      ...graph,
      devices: mergedDevices,
      pushDevices: devices,
      unlinkedDeviceIds: [...new Set(devices.map((row: any) => String(row.deviceId ?? '')).filter(Boolean))].filter(
        (deviceId) => !(graph?.devices ?? []).some((device: any) => String(device.deviceId) === deviceId),
      ),
    };
  }

  @Post('notifications/broadcast')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Queue an announcement for an audience or named individuals' })
  async createBroadcast(@Body() body: any, @Req() req: any) {
    this.logger.log(`Create broadcast request audience=${body?.audience} channels=${JSON.stringify(body?.channels)}`);
    return this.proxyService.forwardToAdmin('CreateNotificationBroadcast', {
      title: body?.title ?? '',
      body: body?.body ?? '',
      type: body?.type ?? 'announcement',
      audience: body?.audience ?? 'all',
      channelsJson: JSON.stringify(Array.isArray(body?.channels) ? body.channels : []),
      targetingJson: JSON.stringify(body?.targets ?? {}),
      imageUrl: body?.imageUrl ?? '',
      deepLink: body?.deepLink ?? '',
      dryRun: Boolean(body?.dryRun),
      createdById: String(req?.user?.id ?? req?.user?.sub ?? ''),
      createdByEmail: String(req?.user?.email ?? ''),
      runAsync: Boolean(body?.async),
    });
  }

  @Get('notifications/broadcasts')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'List broadcast history with per-channel counters' })
  async listBroadcasts(@Query() query: any) {
    return this.proxyService.forwardToAdmin('GetNotificationBroadcasts', {
      page: Number(query.page) || 1,
      limit: Math.min(Number(query.limit) || 20, 100),
      status: query.status || '',
    });
  }

  @Get('notifications/broadcasts/:id')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'One broadcast with its recipient ledger' })
  async getBroadcast(@Param('id') id: string, @Query() query: any) {
    return this.proxyService.forwardToAdmin('GetNotificationBroadcast', {
      id,
      page: Number(query.page) || 1,
      limit: Math.min(Number(query.limit) || 25, 100),
      status: query.status || '',
    });
  }

  @Post('notifications/broadcasts/:id/cancel')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Stop a running broadcast' })
  async cancelBroadcast(@Param('id') id: string) {
    return this.proxyService.forwardToAdmin('CancelNotificationBroadcast', { id });
  }

  @Post('notifications/broadcasts/:id/retry')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Re-queue the recipients that failed' })
  async retryBroadcast(@Param('id') id: string) {
    return this.proxyService.forwardToAdmin('RetryNotificationBroadcast', { id });
  }

  @Post('notifications/broadcasts/run')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Force a dispatcher pass' })
  async runBroadcastPipeline() {
    return this.proxyService.forwardToAdmin('RunBroadcastPipeline', {});
  }

  @Get('customers/export')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Export all customers' })
  async exportCustomers(@Query() query: any) {
    this.logger.log(`Export customers request: ${JSON.stringify(query)}`);
    return this.proxyService.forwardToAdmin('GetAllCustomers', {
      page: Number(query.page) || 1,
      limit: Number(query.limit) || 1000,
      isActive: query.isActive !== undefined ? query.isActive === 'true' : undefined,
    });
  }

  @Get('customers/:customerId')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Get customer details' })
  async getCustomerDetails(@Param('customerId') customerId: string) {
    this.logger.log(`Get customer details request for ${customerId}`);
    const customer = await this.proxyService.forwardToCustomer('GetProfile', { customerId }).catch(() => null);
    if (!customer || (customer as any)?.error) {
      return { customer: null };
    }
    return customer;
  }

  @Get('customers/:customerId/favorites')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Get customer favorites' })
  async getCustomerFavorites(@Param('customerId') customerId: string, @Query() query: any) {
    this.logger.log(`Get customer favorites request for ${customerId}`);
    const customer = await this.proxyService.forwardToCustomer('GetProfile', { customerId }).catch(() => null);
    if (!customer || (customer as any)?.error) {
      return { favorites: [], total: 0 };
    }
    return this.proxyService.forwardToProperty('GetCustomerFavorites', {
      customerId,
      page: Number(query.page) || 1,
      limit: Number(query.limit) || 20,
    });
  }

  @Get('customers/:customerId/bookings')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Get customer bookings' })
  async getCustomerBookings(@Param('customerId') customerId: string, @Query() query: any) {
    this.logger.log(`Get customer bookings request for ${customerId}`);
    const customer = await this.proxyService.forwardToCustomer('GetProfile', { customerId }).catch(() => null);
    if (!customer || (customer as any)?.error) {
      return { bookings: [], total: 0 };
    }
    return this.proxyService.forwardToProperty('GetCustomerBookings', {
      customerId,
      page: Number(query.page) || 1,
      limit: Number(query.limit) || 20,
    });
  }

  @Get('customers/:customerId/invoices')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Get customer invoices' })
  async getCustomerInvoices(@Param('customerId') customerId: string, @Query() query: any) {
    this.logger.log(`Get customer invoices request for ${customerId}`);
    const customer = await this.proxyService.forwardToCustomer('GetProfile', { customerId }).catch(() => null);
    if (!customer || (customer as any)?.error) {
      return { invoices: [], total: 0 };
    }
    return this.proxyService.forwardToCustomer('GetInvoices', {
      customerId,
      page: Number(query.page) || 1,
      limit: Number(query.limit) || 20,
    });
  }

  @Get('customers/:customerId/transactions')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Get customer transactions' })
  async getCustomerTransactions(@Param('customerId') customerId: string, @Query() query: any) {
    this.logger.log(`Get customer transactions request for ${customerId}`);
    const customer = await this.proxyService.forwardToCustomer('GetProfile', { customerId }).catch(() => null);
    if (!customer || (customer as any)?.error) {
      return { transactions: [], total: 0 };
    }
    return this.proxyService.forwardToCustomer('GetTransactions', {
      customerId,
      page: Number(query.page) || 1,
      limit: Number(query.limit) || 20,
    });
  }

  @Post('login')
  @ApiOperation({ summary: 'Admin login (returns base64 token)' })
  async loginAdmin(@Body() body: any) {
    this.logger.log(`Admin login request for ${body.email}`);
    return this.proxyService.forwardToAdmin('LoginAdmin', body);
  }

  @Post('google')
  @ApiOperation({ summary: 'Admin Google sign-in (returns base64 token)' })
  async googleLogin(@Body() body: { idToken: string }) {
    this.logger.log('Admin Google sign-in request');
    return this.proxyService.forwardToAdmin('GoogleLogin', { idToken: body.idToken });
  }

  @Post('register')
  @ApiOperation({ summary: 'Register a new admin via invitation code' })
  async registerAdmin(@Body() body: any) {
    this.logger.log(`Register admin request for ${body.email}`);
    return this.proxyService.forwardToAdmin('RegisterAdmin', body);
  }

  @Post('invitation-code')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Generate an invitation code (super admin only)' })
  async generateInvitationCode(@Body() body: any, @Req() req: any) {
    const adminId = req.user?.sub || req.user?.id;
    this.logger.log(`Generate invitation code request from admin ${adminId}`);
    return this.proxyService.forwardToAdmin('GenerateInvitationCode', {
      ...body,
      superAdminId: adminId,
    });
  }

  @Get('pending/documents')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Get pending broker verification documents' })
  async getPendingDocuments() {
    this.logger.log('Get pending documents request');
    return this.proxyService.forwardToAdmin('GetPendingDocuments', {});
  }

  /* ---- Landlord & title (UgNLIS) verifications ---- */

  @Get('landlord-verifications')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'List landlord & title verifications submitted by brokers' })
  async getLandlordVerifications(@Query() query: any) {
    this.logger.log(`Get landlord verifications request: ${JSON.stringify(query)}`);
    return this.proxyService.forwardToBroker('GetLandlordVerifications', {
      page: Number(query.page) || 1,
      limit: Number(query.limit) || 20,
      status: query.status || 'all',
      brokerCode: query.brokerCode || '',
    });
  }

  /**
   * Stops the escrow sweep from retrying a reversal that keeps failing.
   *
   * The provider rejects the disbursement, so every sweep burns a provider
   * call and writes another failed transaction row for a booking that will
   * never succeed. An admin can stop the retries from the transactions table
   * and deal with the booking by hand.
   */
  @Post('bookings/:bookingCode/stop-reversal')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Stop the escrow sweep from retrying a failed reversal' })
  async stopBookingEscrowReversal(
    @Param('bookingCode') bookingCode: string,
    @Body() body: any,
    @Req() req: any,
  ) {
    const adminId = req.user?.sub || req.user?.id;
    const adminUsername = req.user?.username || req.user?.email || '';
    this.logger.log(
      `Stop escrow reversal retries for booking ${bookingCode} by admin ${adminId}`,
    );
    return this.proxyService.forwardToProperty('StopBookingEscrowReversal', {
      bookingCode,
      reason: body?.reason || '',
      adminUsername,
    });
  }

  /**
   * Starts the escrow sweep retrying a booking again after an admin stopped
   * the retries.
   */
  @Post('bookings/:bookingCode/resume-reversal')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Resume the escrow sweep retries for a stopped reversal' })
  async resumeBookingEscrowReversal(
    @Param('bookingCode') bookingCode: string,
    @Req() req: any,
  ) {
    const adminId = req.user?.sub || req.user?.id;
    const adminUsername = req.user?.username || req.user?.email || '';
    this.logger.log(
      `Resume escrow reversal retries for booking ${bookingCode} by admin ${adminId}`,
    );
    return this.proxyService.forwardToProperty('ResumeBookingEscrowReversal', {
      bookingCode,
      adminUsername,
    });
  }

  @Post('landlord-verifications/:verificationId/approve')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Approve a landlord verification with the Ministry instrument number' })
  async approveLandlordVerification(
    @Param('verificationId') verificationId: string,
    @Body() body: any,
    @Req() req: any,
  ) {
    const adminId = req.user?.sub || req.user?.id;
    this.logger.log(`Approve landlord verification ${verificationId} by admin ${adminId} instrument=${body.instrumentNumber}`);
    return this.proxyService.forwardToBroker('ApproveLandlordVerification', {
      verificationId,
      adminId,
      instrumentNumber: body.instrumentNumber || '',
    });
  }

  @Post('landlord-verifications/:verificationId/reject')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Reject a landlord verification and email the broker the exact reason' })
  async rejectLandlordVerification(
    @Param('verificationId') verificationId: string,
    @Body() body: any,
    @Req() req: any,
  ) {
    const adminId = req.user?.sub || req.user?.id;
    this.logger.log(`Reject landlord verification ${verificationId} by admin ${adminId}`);
    return this.proxyService.forwardToBroker('RejectLandlordVerification', {
      verificationId,
      adminId,
      reason: body.reason || '',
    });
  }

  /* ---- Landlord phone numbers (landlord registry) ---- */

  @Get('landlord-registry/:landlordNin/phones')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'List the phone numbers registered against a landlord and the one selected for SMS' })
  async getLandlordRegistryPhones(@Param('landlordNin') landlordNin: string) {
    this.logger.log(`Get landlord registry phones for ${landlordNin}`);
    return this.proxyService.forwardToBroker('GetLandlordRegistryPhones', { landlordNin });
  }

  @Post('landlord-registry/:landlordNin/phones')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Register an additional phone number for a landlord' })
  async addLandlordRegistryPhone(
    @Param('landlordNin') landlordNin: string,
    @Body() body: any,
  ) {
    this.logger.log(`Add landlord registry phone for ${landlordNin}: ${body?.phoneNumber}`);
    return this.proxyService.forwardToBroker('AddLandlordRegistryPhone', {
      landlordNin,
      phoneNumber: body?.phoneNumber || '',
      label: body?.label || '',
    });
  }

  @Post('landlord-registry/:landlordNin/phones/select')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Choose which of a landlord\u2019s numbers receives their SMS OTPs' })
  async selectLandlordRegistryPhone(
    @Param('landlordNin') landlordNin: string,
    @Body() body: any,
  ) {
    this.logger.log(`Select landlord registry phone for ${landlordNin}: ${body?.phoneNumber}`);
    return this.proxyService.forwardToBroker('SelectLandlordRegistryPhone', {
      landlordNin,
      phoneNumber: body?.phoneNumber || '',
    });
  }

  @Post('landlord-registry/:landlordNin/phones/remove')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Remove one of a landlord\u2019s registered phone numbers' })
  async removeLandlordRegistryPhone(
    @Param('landlordNin') landlordNin: string,
    @Body() body: any,
  ) {
    this.logger.log(`Remove landlord registry phone for ${landlordNin}: ${body?.phoneNumber}`);
    return this.proxyService.forwardToBroker('RemoveLandlordRegistryPhone', {
      landlordNin,
      phoneNumber: body?.phoneNumber || '',
    });
  }

  @Post('brokers/:brokerId/approve-document')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Approve/reject a broker document' })
  async approveBrokerDocument(
    @Param('brokerId') brokerId: string,
    @Body() body: any,
    @Req() req: any,
  ) {
    const adminId = req.user?.sub || req.user?.id;
    this.logger.log(`Approve broker document request for broker ${brokerId} by admin ${adminId}`);
    return this.proxyService.forwardToAdmin('ApproveBrokerDocument', {
      brokerId,
      adminId,
      ...body,
    });
  }

  @Delete('brokers/:brokerId')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Delete a broker (super admin only)' })
  async deleteBroker(
    @Param('brokerId') brokerId: string,
    @Body() body: any,
    @Req() req: any,
  ) {
    const adminId = req.user?.sub || req.user?.id;
    this.logger.log(`Delete broker request for ${brokerId} by admin ${adminId}`);
    return this.proxyService.forwardToAdmin('DeleteBroker', {
      brokerId,
      adminId,
    });
  }

  @Put('brokers/:brokerId/tier')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Edit a broker subscription tier (super admin only)' })
  async editBrokerTier(
    @Param('brokerId') brokerId: string,
    @Body() body: any,
    @Req() req: any,
  ) {
    const adminId = req.user?.sub || req.user?.id;
    this.logger.log(`Edit broker tier request for ${brokerId} by admin ${adminId}`);
    return this.proxyService.forwardToAdmin('EditBrokerTier', {
      brokerId,
      adminId,
      tier: body.tier,
    });
  }

  @Post('pending/verifications/approve-all')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Approve all pending broker verifications' })
  async approveAllPendingVerifications(@Body() body: any, @Req() req: any) {
    const adminId = req.user?.sub || req.user?.id;
    this.logger.log(`Approve all pending verifications request by admin ${adminId}`);
    return this.proxyService.forwardToAdmin('ApproveAllPendingVerifications', {
      adminId,
    });
  }

  @Get('notifications')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Get sent admin notifications/messages' })
  async getNotifications(@Query() query: any) {
    this.logger.log(`Get notifications request: ${JSON.stringify(query)}`);
    return this.proxyService.forwardToAdmin('GetNotifications', query);
  }

  @Get('wallet')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Get platform commission wallet' })
  async getWallet(@Query() query: any) {
    this.logger.log(`Get wallet request: ${JSON.stringify(query)}`);
    return this.proxyService.forwardToAdmin('GetWallet', query);
  }

  @Post('withdraw')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Withdraw from platform commission wallet' })
  async withdraw(@Body() body: any) {
    this.logger.log(`Admin withdraw request: amount=${body.amount}`);
    return this.proxyService.forwardToAdmin('Withdraw', body);
  }

  @Post('withdraw/otp/send')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Send withdrawal OTP to admin email' })
  async sendWithdrawalOtp(@Body() body: { email: string; amount: number; walletType?: string }) {
    this.logger.log(`Send withdrawal OTP request for ${body.email}`);
    return this.proxyService.forwardToAdmin('SendWithdrawalOtp', body);
  }

  @Post('withdraw/otp/verify')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Verify withdrawal OTP' })
  async verifyWithdrawalOtp(@Body() body: { email: string; otp: string }) {
    this.logger.log(`Verify withdrawal OTP request for ${body.email}`);
    return this.proxyService.forwardToAdmin('VerifyWithdrawalOtp', body);
  }

  @Post('forgot-password/otp/send')
  @ApiOperation({ summary: 'Send forgot password OTP to admin email' })
  async sendForgotPasswordOtp(@Body() body: { email: string }) {
    this.logger.log(`Send admin forgot password OTP request for ${body.email}`);
    return this.proxyService.forwardToAdmin('SendForgotPasswordOtp', body);
  }

  @Post('forgot-password/otp/verify')
  @ApiOperation({ summary: 'Verify forgot password OTP' })
  async verifyForgotPasswordOtp(@Body() body: { email: string; otp: string }) {
    this.logger.log(`Verify admin forgot password OTP request for ${body.email}`);
    return this.proxyService.forwardToAdmin('VerifyForgotPasswordOtp', body);
  }

  @Post('forgot-password/reset')
  @ApiOperation({ summary: 'Reset admin password after OTP verification' })
  async resetAdminPassword(@Body() body: { email: string; otp: string; password: string }) {
    this.logger.log(`Reset admin password request for ${body.email}`);
    return this.proxyService.forwardToAdmin('ResetAdminPassword', {
      email: body.email,
      otp: body.otp,
      password: body.password,
    });
  }

  @Get('tiers')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Get subscription tier prices' })
  async getTiers() {
    this.logger.log('Get tiers request');
    return this.proxyService.forwardToAdmin('GetTiers', {});
  }

  @Put('tiers/:tier')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Update a subscription tier price' })
  async updateTierPrice(@Param('tier') tier: string, @Body() body: any, @Req() req: any) {
    const adminId = req.user?.sub || req.user?.id;
    this.logger.log(`Update tier price request for ${tier} by admin ${adminId}`);
    return this.proxyService.forwardToAdmin('UpdateTierPrice', {
      tier,
      price: Number(body.price),
    });
  }

  @Get('invoices')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Get broker subscription invoices, optionally scoped to one broker' })
  async getInvoices(@Query() query: any) {
    this.logger.log(`Get invoices request: ${JSON.stringify(query)}`);
    return this.proxyService.forwardToAdmin('GetInvoices', {
      page: Number(query.page) || 1,
      limit: Number(query.limit) || 20,
      status: query.status || '',
      brokerCode: query.brokerCode || '',
    });
  }

  @Get('brokers/:brokerId/invoices')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Invoices for one broker account' })
  async getBrokerInvoices(@Param('brokerId') brokerId: string, @Query() query: any) {
    this.logger.log(`Get broker invoices request for ${brokerId}`);
    return this.proxyService.forwardToAdmin('GetInvoices', {
      page: Number(query.page) || 1,
      limit: Number(query.limit) || 20,
      status: query.status || '',
      brokerCode: brokerId,
    });
  }

  @Get('comments')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Get all property comments for admin' })
  async getAllComments(@Query() query: any) {
    this.logger.log(`Get all comments request: ${JSON.stringify(query)}`);
    return this.proxyService.forwardToProperty('GetAllComments', {
      page: Number(query.page) || 1,
      limit: Number(query.limit) || 20,
      propertyId: query.propertyId || '',
      brokerCode: query.brokerCode || '',
    });
  }

  @Get('favorites')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Get all customer favorites for admin' })
  async getAllFavorites(@Query() query: any) {
    this.logger.log(`Get all favorites request: ${JSON.stringify(query)}`);
    return this.proxyService.forwardToProperty('GetAllCustomerFavorites', {
      page: Number(query.page) || 1,
      limit: Number(query.limit) || 20,
    });
  }

  @Get('searches')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Get all customer searches for admin' })
  async getAllSearches(@Query() query: any) {
    this.logger.log(`Get all searches request: ${JSON.stringify(query)}`);
    const result: any = await this.proxyService.forwardToProperty('GetAllCustomerSearches', {
      page: Number(query.page) || 1,
      limit: Number(query.limit) || 20,
      customerId: query.customerId || '',
      deviceId: query.deviceId || '',
      query: query.query || query.q || '',
      propertyType: query.propertyType || '',
      location: query.location || '',
      brokerCode: query.brokerCode || '',
      brokerBrandName: query.brokerBrandName || '',
      listingKind: query.listingKind || '',
      hasVideoTour: query.hasVideoTour === true || query.hasVideoTour === 'true',
      subCounty: query.subCounty || '',
      district: query.district || '',
      minPrice: Number(query.minPrice) || 0,
      maxPrice: Number(query.maxPrice) || 0,
      fromDate: query.fromDate || '',
      toDate: query.toDate || '',
      lat: Number(query.lat) || 0,
      lng: Number(query.lng) || 0,
      radiusKm: Number(query.radiusKm) || 0,
    });

    if (result && result.searches) {
      result.searches = result.searches.map((s: any) => {
        let parsedFilters = null;
        if (s.filters) {
          try {
            parsedFilters = typeof s.filters === 'string' ? JSON.parse(s.filters) : s.filters;
          } catch {
            parsedFilters = null;
          }
        }
        return { ...s, filters: parsedFilters };
      });
    }

    return result;
  }

  @Get('searches/:id')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Get single customer search by ID with full details' })
  async getSearchById(@Param('id') id: string) {
    this.logger.log(`Get search by id request: ${id}`);
    const result: any = await this.proxyService.forwardToProperty('GetCustomerSearchById', { id });
    if (result && result.filters) {
      try {
        result.filters = typeof result.filters === 'string' ? JSON.parse(result.filters) : result.filters;
      } catch {
        result.filters = null;
      }
    }
    return result;
  }

  @Delete('searches/batch-delete')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Delete multiple customer searches' })
  async deleteSearches(@Body() body: { searchIds: string[] }) {
    this.logger.log(`Delete searches request for ${body.searchIds?.length ?? 0} ids`);
    return this.proxyService.forwardToProperty('DeleteCustomerSearches', { ids: body?.searchIds ?? [] });
  }

  @Delete('searches/:id')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Delete a single customer search' })
  async deleteSearch(@Param('id') id: string) {
    this.logger.log(`Delete search request for ${id}`);
    return this.proxyService.forwardToProperty('DeleteCustomerSearch', { id });
  }

  @Delete('invoices/batch-delete')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Delete multiple invoices' })
  async deleteInvoices(@Body() body: { invoiceIds: string[] }) {
    this.logger.log(`Delete invoices request for ${body.invoiceIds?.length ?? 0} ids`);
    return this.proxyService.forwardToAdmin('DeleteInvoices', { invoiceIds: body?.invoiceIds ?? [] });
  }

  @Delete('invoices/:invoiceId')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Delete a single invoice' })
  async deleteInvoice(@Param('invoiceId') invoiceId: string) {
    this.logger.log(`Delete invoice request for ${invoiceId}`);
    return this.proxyService.forwardToAdmin('DeleteInvoice', { invoiceId });
  }
}
