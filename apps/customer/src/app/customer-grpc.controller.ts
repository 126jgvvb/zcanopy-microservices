import { Controller, Logger } from '@nestjs/common';
import { GrpcMethod } from '@nestjs/microservices';
import { CustomerService } from './customer.service';
import { NotificationInboxService } from './notification-inbox.service';
import type {
  RegisterCustomerDto,
  LoginCustomerDto,
  LoginCustomerGoogleDto,
  ConfirmOtpDto,
  UpdatePhoneDto,
  GetProfileDto,
  GetWalletBalanceDto,
  LogoutDto,
  UnsubscribeDto,
  GetInvoicesDto,
  GetTransactionsDto,
  GetMessagesDto,
  SendMessageDto,
  GetNotificationsDto,
  InitiateTransactionDto,
  RecordSearchDto,
  GetCustomerSearchesDto,
  VideoToursQueryDto,
  AllPropertiesQueryDto,
  ExplorerQueryDto,
  GetPropertyDetailsDto,
  SimilarPropertiesQueryDto,
  SearchQueryDto,
  GetAllCustomersDto,
  GetCustomerIdByEmailDto,
  ForgotPasswordDto,
  VerifyForgotPasswordOtpDto,
  ResetCustomerPasswordDto,
  CreateNotificationDto,
} from './dtos/customer-grpc.dto';

@Controller()
export class CustomerGrpcController {
  private readonly logger = new Logger(CustomerGrpcController.name);

  constructor(
    private readonly customerService: CustomerService,
    private readonly inbox: NotificationInboxService,
  ) {}

  @GrpcMethod('CustomerService', 'RegisterCustomer')
  async registerCustomer(dto: RegisterCustomerDto) {
    this.logger.log(`gRPC RegisterCustomer for email=${dto.email}`);
    return this.customerService.registerCustomer(dto);
  }

  @GrpcMethod('CustomerService', 'LoginCustomer')
  async loginCustomer(dto: LoginCustomerDto) {
    this.logger.log(`gRPC LoginCustomer for email=${dto.email}`);
    return this.customerService.loginCustomer(dto);
  }

  @GrpcMethod('CustomerService', 'LoginCustomerGoogle')
  async loginCustomerGoogle(dto: LoginCustomerGoogleDto) {
    this.logger.log(`gRPC LoginCustomerGoogle for googleId=${dto.googleId}`);
    return this.customerService.loginCustomerGoogle(dto);
  }

  @GrpcMethod('CustomerService', 'ConfirmOtp')
  async confirmOtp(dto: ConfirmOtpDto) {
    this.logger.log(`gRPC ConfirmOtp for email=${dto.email}`);
    return this.customerService.confirmOtp(dto);
  }

  @GrpcMethod('CustomerService', 'GetCustomerIdByEmail')
  async getCustomerIdByEmail(dto: GetCustomerIdByEmailDto) {
    this.logger.log(`gRPC GetCustomerIdByEmail for email=${dto.email}`);
    const customerId = await this.customerService.getCustomerIdByEmail(dto.email);
    return { customerId };
  }

  @GrpcMethod('CustomerService', 'UpdatePhoneNumber')
  async updatePhoneNumber(dto: UpdatePhoneDto) {
    this.logger.log(`gRPC UpdatePhoneNumber for customer=${dto.customerId}`);
    return this.customerService.updatePhoneNumber(dto.customerId, dto.phoneNumber);
  }

  @GrpcMethod('CustomerService', 'GetProfile')
  async getProfile(dto: GetProfileDto) {
    this.logger.log(`gRPC GetProfile for customer=${dto.customerId}`);
    const profile = await this.customerService.getProfile(dto.customerId);
    return { customer: profile };
  }

  @GrpcMethod('CustomerService', 'GetWalletBalance')
  async getWalletBalance(dto: GetWalletBalanceDto) {
    this.logger.log(`gRPC GetWalletBalance for customer=${dto.customerId}`);
    return this.customerService.getWalletBalance(dto.customerId);
  }

  @GrpcMethod('CustomerService', 'Logout')
  async logout(dto: LogoutDto) {
    this.logger.log(`gRPC Logout for customer=${dto.customerId}`);
    return this.customerService.logout(dto.customerId);
  }

  @GrpcMethod('CustomerService', 'Unsubscribe')
  async unsubscribe(dto: UnsubscribeDto) {
    this.logger.log(`gRPC Unsubscribe for customer=${dto.customerId}`);
    return this.customerService.unsubscribe(dto.customerId);
  }

  @GrpcMethod('CustomerService', 'GetInvoices')
  async getInvoices(dto: GetInvoicesDto) {
    this.logger.log(`gRPC GetInvoices for customer=${dto.customerId}`);
    return this.customerService.getInvoices(dto.customerId, dto.page, dto.limit);
  }

  @GrpcMethod('CustomerService', 'GetTransactions')
  async getTransactions(dto: GetTransactionsDto) {
    this.logger.log(`gRPC GetTransactions for customer=${dto.customerId}`);
    return this.customerService.getTransactions(dto.customerId, dto.page, dto.limit);
  }

  @GrpcMethod('CustomerService', 'GetMessages')
  async getMessages(dto: GetMessagesDto) {
    this.logger.log(`gRPC GetMessages for customer=${dto.customerId}`);
    return this.customerService.getMessages(dto.customerId, dto.page, dto.limit);
  }

  @GrpcMethod('CustomerService', 'SendMessage')
  async sendMessage(dto: SendMessageDto) {
    this.logger.log(`gRPC SendMessage for customer=${dto.customerId}`);
    return this.customerService.sendMessage(dto);
  }

  @GrpcMethod('CustomerService', 'GetNotifications')
  async getNotifications(dto: GetNotificationsDto) {
    this.logger.log(`gRPC GetNotifications for customer=${dto.customerId}`);
    return this.customerService.getNotifications(dto.customerId, dto.page, dto.limit);
  }

  @GrpcMethod('CustomerService', 'InitiateTransaction')
  async initiateTransaction(dto: InitiateTransactionDto) {
    this.logger.log(`gRPC InitiateTransaction for customer=${dto.customerId}`);
    return this.customerService.initiateTransaction(dto);
  }

  @GrpcMethod('CustomerService', 'RecordSearch')
  async recordSearch(dto: RecordSearchDto) {
    this.logger.log(`gRPC RecordSearch for customer=${dto.customerId}`);
    return this.customerService.recordSearch(dto);
  }

  @GrpcMethod('CustomerService', 'Search')
  async search(dto: SearchQueryDto) {
    this.logger.log(`gRPC Search for customer=${dto.customerId}`);
    return this.customerService.search(dto);
  }

  @GrpcMethod('CustomerService', 'GetCustomerSearches')
  async getCustomerSearches(dto: GetCustomerSearchesDto) {
    this.logger.log(`gRPC GetCustomerSearches for customer=${dto.customerId}`);
    return this.customerService.getCustomerSearches(dto.customerId, dto.page, dto.limit);
  }

  @GrpcMethod('CustomerService', 'VideoTours')
  async videoTours(dto: VideoToursQueryDto) {
    this.logger.log(`gRPC VideoTours for customer=${dto.customerId}`);
    return this.customerService.videoTours(dto.customerId, dto);
  }

  @GrpcMethod('CustomerService', 'GetAllProperties')
  async getAllProperties(dto: AllPropertiesQueryDto) {
    this.logger.log(`gRPC GetAllProperties for customer=${dto.customerId}`);
    return this.customerService.getAllProperties(dto.customerId, dto);
  }

  @GrpcMethod('CustomerService', 'Explorer')
  async explorer(dto: ExplorerQueryDto) {
    this.logger.log(`gRPC Explorer for customer=${dto.customerId}`);
    return this.customerService.explorer(dto.customerId, dto);
  }

  @GrpcMethod('CustomerService', 'GetPropertyDetails')
  async getPropertyDetails(dto: GetPropertyDetailsDto) {
    this.logger.log(`gRPC GetPropertyDetails for customer=${dto.customerId} property=${dto.propertyId}`);
    return this.customerService.getPropertyDetails(dto.customerId, dto.propertyId);
  }

  @GrpcMethod('CustomerService', 'GetSimilarProperties')
  async getSimilarProperties(dto: SimilarPropertiesQueryDto) {
    this.logger.log(`gRPC GetSimilarProperties for customer=${dto.customerId} property=${dto.propertyId}`);
    return this.customerService.getSimilarProperties(dto.customerId, dto.propertyId);
  }

  @GrpcMethod('CustomerService', 'GetAllCustomers')
  async getAllCustomers(dto: GetAllCustomersDto) {
    this.logger.log(`gRPC GetAllCustomers request`);
    return this.customerService.getAllCustomers(dto);
  }

  @GrpcMethod('CustomerService', 'ForgotPassword')
  async forgotPassword(dto: ForgotPasswordDto) {
    this.logger.log(`gRPC ForgotPassword for email=${dto.email}`);
    return this.customerService.forgotPassword(dto);
  }

  @GrpcMethod('CustomerService', 'VerifyForgotPasswordOtp')
  async verifyForgotPasswordOtp(dto: VerifyForgotPasswordOtpDto) {
    this.logger.log(`gRPC VerifyForgotPasswordOtp for email=${dto.email}`);
    return this.customerService.verifyForgotPasswordOtp(dto);
  }

  @GrpcMethod('CustomerService', 'ResetCustomerPassword')
  async resetCustomerPassword(dto: ResetCustomerPasswordDto) {
    this.logger.log(`gRPC ResetCustomerPassword for email=${dto.email}`);
    return this.customerService.resetCustomerPassword(dto);
  }

  @GrpcMethod('CustomerService', 'CreateNotification')
  async createNotification(dto: CreateNotificationDto) {
    this.logger.log(`gRPC CreateNotification for customer=${dto.customerId}`);
    return this.customerService.createNotification(dto);
  }

  @GrpcMethod('CustomerService', 'GetNotificationInbox')
  async getInbox(dto: { customerId?: string; deviceId?: string; page?: number; limit?: number }) {
    return this.inbox.list(
      { customerId: dto.customerId, deviceId: dto.deviceId },
      dto.page,
      dto.limit,
    );
  }

  @GrpcMethod('CustomerService', 'GetUnreadNotificationCount')
  async getUnreadCount(dto: { customerId?: string; deviceId?: string }) {
    const count = await this.inbox.unreadCount({ customerId: dto.customerId, deviceId: dto.deviceId });
    return { unreadCount: count };
  }

  @GrpcMethod('CustomerService', 'MarkNotificationsRead')
  async markRead(dto: { customerId?: string; deviceId?: string; idsJson?: string; all?: boolean }) {
    let ids: string[] = [];
    if (dto.idsJson) {
      try {
        const parsed = JSON.parse(dto.idsJson) as unknown;
        ids = Array.isArray(parsed) ? parsed.map((id) => String(id)) : [];
      } catch {
        ids = [];
      }
    }
    const result = await this.inbox.markRead({ customerId: dto.customerId, deviceId: dto.deviceId }, { ids, all: dto.all });
    return { success: true, updated: result.updated };
  }

  @GrpcMethod('CustomerService', 'SaveCustomerPushToken')
  async savePushToken(dto: { token?: string; deviceId?: string; customerId?: string; platform?: string }) {
    this.logger.log(`gRPC SaveCustomerPushToken device=${dto.deviceId} customer=${dto.customerId}`);
    return this.inbox.saveToken({
      token: dto.token || '',
      deviceId: dto.deviceId,
      customerId: dto.customerId,
      platform: dto.platform,
    });
  }

  @GrpcMethod('CustomerService', 'DeactivatePushTokens')
  async deactivatePushTokens(dto: { tokensJson?: string; reason?: string }) {
    let tokens: string[] = [];
    try {
      const parsed = JSON.parse(dto.tokensJson || '[]') as unknown;
      tokens = Array.isArray(parsed) ? parsed.map((token) => String(token)) : [];
    } catch {
      tokens = [];
    }
    const affected = await this.inbox.deactivateTokens(tokens, dto.reason || 'invalid');
    return { success: true, deactivated: affected };
  }

  @GrpcMethod('CustomerService', 'ClaimDeviceNotifications')
  async claimDeviceNotifications(dto: { deviceId?: string; customerId?: string }) {
    const updated = await this.inbox.claimDeviceRows(dto.deviceId || '', dto.customerId || '');
    return { success: true, claimed: updated };
  }

  /** Called by the property service's match-alert worker. */
  @GrpcMethod('CustomerService', 'DeliverMatchAlert')
  async deliverMatchAlert(dto: {
    requestId?: string;
    customerId?: string;
    deviceId?: string;
    title?: string;
    body?: string;
    type?: string;
    dataJson?: string;
    imageUrl?: string;
    propertyId?: string;
    badge?: number;
  }) {
    return this.inbox.deliverMatchAlert(dto as any);
  }

  @GrpcMethod('CustomerService', 'GetCustomerDevices')
  async getCustomerDevices(dto: { customerId?: string }) {
    const devices = await this.inbox.listDevices(dto?.customerId || '');
    return devices;
  }

  @GrpcMethod('CustomerService', 'GetCustomerPushTokens')
  async getCustomerPushTokens(dto: { customerId?: string; deviceId?: string }) {
    const tokens = await this.inbox.pushTokens({
      customerId: dto?.customerId,
      deviceId: dto?.deviceId,
    });
    return { tokens, count: tokens.length };
  }
}
