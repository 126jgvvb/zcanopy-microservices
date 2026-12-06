import { Controller, Logger} from '@nestjs/common';
import { AdminService } from './admin.service';
import { BroadcastService } from './broadcast.service';
import { GrpcMethod } from '@nestjs/microservices';

@Controller()
export class AdminController {
  private readonly logger = new Logger(AdminController.name);

  constructor(
    private readonly adminService: AdminService,
    private readonly broadcasts: BroadcastService,
  ) {}

  @GrpcMethod('AdminService', 'GetCommissions')
  async getCommissions() {
    this.logger.log('Received get-commissions request');
    return this.adminService.getCommissions();
  }

  @GrpcMethod('AdminService', 'RegisterAdmin')
  async registerAdmin(dto: any) {
    this.logger.log(`Received register-admin request for ${dto.email}`);
    return this.adminService.registerAdmin(dto);
  }

  @GrpcMethod('AdminService', 'LoginAdmin')
  async loginAdmin(dto: any) {
    this.logger.log(`Received login-admin request for ${dto.email}`);
    return this.adminService.loginAdmin(dto);
  }

  @GrpcMethod('AdminService', 'ValidateAdmin')
  async validateAdmin(dto: any) {
    this.logger.log(`Received validate-admin request for ${dto.email}`);
    return this.adminService.validateAdmin(dto);
  }

  @GrpcMethod('AdminService', 'GetAdminById')
  async getAdminById(dto: any) {
    this.logger.log(`Received get-admin-by-id request for ${dto.id}`);
    return this.adminService.getAdminById(dto);
  }

  @GrpcMethod('AdminService', 'GetAllBrokers')
  async getAllBrokers(dto: any) {
    this.logger.log('Received getAllBrokers request');
    return this.adminService.getAllBrokers(dto);
  }

  @GrpcMethod('AdminService', 'GetPendingVerifications')
  async getPendingVerifications(dto: any) {
    this.logger.log('Received getPendingVerifications request');
    return this.adminService.getPendingVerifications(dto);
  }

  @GrpcMethod('AdminService', 'GetProperties')
  async getProperties(dto: any) {
    this.logger.log('Received getProperties request');
    return this.adminService.getProperties(dto);
  }

  @GrpcMethod('AdminService', 'GetRecentSignups')
  async getRecentSignups(dto: any) {
    this.logger.log('Received getRecentSignups request');
    return this.adminService.getRecentSignups(dto);
  }

  @GrpcMethod('AdminService', 'GetPropertyLocations')
  async getPropertyLocations() {
    this.logger.log('Received getPropertyLocations request');
    return this.adminService.getPropertyLocations();
  }

  @GrpcMethod('AdminService', 'GetAllAdmins')
  async getAllAdmins() {
    this.logger.log('Received getAllAdmins request');
    return this.adminService.getAllAdmins();
  }

  @GrpcMethod('AdminService', 'GenerateInvitationCode')
  async generateInvitationCode(dto: { superAdminId: number; role: string; expiryHours: number }) {
    this.logger.log(`Received generateInvitationCode request from ${dto.superAdminId}`);
    return this.adminService.generateInvitationCode(dto);
  }

  @GrpcMethod('AdminService', 'GetPendingDocuments')
  async getPendingDocuments() {
    this.logger.log('Received getPendingDocuments request');
    return this.adminService.getPendingDocuments();
  }

  @GrpcMethod('AdminService', 'GetSystemMessages')
  async getSystemMessages(dto: any) {
    this.logger.log('Received getSystemMessages request');
    return this.adminService.getSystemMessages(dto);
  }

  @GrpcMethod('AdminService', 'GetClientMessages')
  async getClientMessages(dto: any) {
    this.logger.log('Received getClientMessages request');
    return this.adminService.getClientMessages(dto);
  }

  @GrpcMethod('AdminService', 'GetComments')
  async getComments(dto: any) {
    this.logger.log('Received getComments request');
    return this.adminService.getComments(dto);
  }

  @GrpcMethod('AdminService', 'GetBrokerDetails')
  async getBrokerDetails(dto: any) {
    this.logger.log(`Received getBrokerDetails request for ${dto.brokerId}`);
    return this.adminService.getBrokerDetails(dto);
  }

  @GrpcMethod('AdminService', 'GetBrokerDetailsFromCache')
  async getBrokerDetailsFromCache(dto: any) {
    this.logger.log(`Received getBrokerDetailsFromCache request for ${dto.brokerId}`);
    return this.adminService.getBrokerDetailsFromCache(dto);
  }

  @GrpcMethod('AdminService', 'ApproveBrokerDocument')
  async approveBrokerDocument(dto: any) {
    this.logger.log(`Received approveBrokerDocument request for broker ${dto.brokerId}`);
    return this.adminService.approveBrokerDocument(dto);
  }

  @GrpcMethod('AdminService', 'DeleteBroker')
  async deleteBroker(dto: any) {
    this.logger.log(`Received deleteBroker request for ${dto.brokerId}`);
    return this.adminService.deleteBroker(dto);
  }

  @GrpcMethod('AdminService', 'EditBrokerTier')
  async editBrokerTier(dto: any) {
    this.logger.log(`Received editBrokerTier request for ${dto.brokerId}`);
    return this.adminService.editBrokerTier(dto);
  }

  @GrpcMethod('AdminService', 'GetBrokerProperties')
  async getBrokerProperties(dto: any) {
    this.logger.log(`Received getBrokerProperties request for ${dto.brokerId}`);
    return this.adminService.getBrokerProperties(dto);
  }

  @GrpcMethod('AdminService', 'GetMonthlyIncome')
  async getMonthlyIncome() {
    this.logger.log('Received getMonthlyIncome request');
    return this.adminService.getMonthlyIncome();
  }

  @GrpcMethod('AdminService', 'GetCurrentCommission')
  async getCurrentCommission() {
    this.logger.log('Received getCurrentCommission request');
    return this.adminService.getCurrentCommission();
  }

  @GrpcMethod('AdminService', 'GetTransactions')
  async getTransactions(dto: any) {
    this.logger.log('Received getTransactions request');
    return this.adminService.getTransactions(dto);
  }

  @GrpcMethod('AdminService', 'UpdateAdminEmail')
  async updateAdminEmail(dto: any) {
    this.logger.log(`Received updateAdminEmail request for ${dto.adminId}`);
    return this.adminService.updateAdminEmail(dto);
  }

  @GrpcMethod('AdminService', 'UpdateAdminSms')
  async updateAdminSms(dto: any) {
    this.logger.log(`Received updateAdminSms request for ${dto.adminId}`);
    return this.adminService.updateAdminSms(dto);
  }

  @GrpcMethod('AdminService', 'UpdateAdminUsername')
  async updateAdminUsername(dto: any) {
    this.logger.log(`Received updateAdminUsername request for ${dto.adminId}`);
    return this.adminService.updateAdminUsername(dto);
  }

  @GrpcMethod('AdminService', 'GetLogs')
  async getLogs(dto: any) {
    this.logger.log('Received getLogs request');
    return this.adminService.getLogs(dto);
  }

  @GrpcMethod('AdminService', 'AddAdmin')
  async addAdmin(dto: any) {
    this.logger.log(`Received addAdmin request for ${dto.email}`);
    return this.adminService.addAdmin(dto);
  }

  @GrpcMethod('AdminService', 'DeleteAdmin')
  async deleteAdmin(dto: any) {
    this.logger.log(`Received deleteAdmin request for ${dto.adminId}`);
    return this.adminService.deleteAdmin(dto);
  }

  @GrpcMethod('AdminService', 'FreezeAdmin')
  async freezeAdmin(dto: any) {
    this.logger.log(`Received freezeAdmin request for ${dto.adminId}`);
    return this.adminService.freezeAdmin(dto);
  }

  @GrpcMethod('AdminService', 'SendMessage')
  async sendMessage(dto: {adminId,adminUsername,recipientType,recipientPhone,recipientEmail,recipientName,messageType,subject,body,channel}) {
    this.logger.log(`Received sendMessage request from  ${JSON.stringify(dto)}`);
    return this.adminService.sendMessage(dto);
  }

  @GrpcMethod('AdminService', 'SendMessageToAudience')
  async sendMessageToAudience(dto: {adminId,adminUsername,audience,channel,subject,body,messageType}) {
    this.logger.log(`Received sendMessageToAudience request for ${dto.audience} via ${dto.channel}`);
    return this.adminService.sendMessageToAudience(dto);
  }

  @GrpcMethod('AdminService', 'Withdraw')
  async withdraw(dto: any) {
    this.logger.log(`Received admin withdraw request: amount=${dto.amount}, phone=${dto.phoneNumber}`);
    return this.adminService.withdraw(dto);
  }

  @GrpcMethod('AdminService', 'SendWithdrawalOtp')
  async sendWithdrawalOtp(dto: any) {
    this.logger.log(`Received admin send withdrawal OTP request: email=${dto.email}, amount=${dto.amount}`);
    return this.adminService.sendWithdrawalOtp(dto);
  }

  @GrpcMethod('AdminService', 'VerifyWithdrawalOtp')
  async verifyWithdrawalOtp(dto: any) {
    this.logger.log(`Received admin verify withdrawal OTP request: email=${dto.email}`);
    return this.adminService.verifyWithdrawalOtp(dto);
  }

  @GrpcMethod('AdminService', 'SendForgotPasswordOtp')
  async sendForgotPasswordOtp(dto: any) {
    this.logger.log(`Received admin forgot password OTP request: email=${dto.email}`);
    return this.adminService.sendForgotPasswordOtp(dto);
  }

  @GrpcMethod('AdminService', 'VerifyForgotPasswordOtp')
  async verifyForgotPasswordOtp(dto: any) {
    this.logger.log(`Received admin verify forgot password OTP request: email=${dto.email}`);
    return this.adminService.verifyForgotPasswordOtp(dto);
  }

  @GrpcMethod('AdminService', 'ResetAdminPassword')
  async resetAdminPassword(dto: any) {
    this.logger.log(`Received admin reset password request: email=${dto.email}`);
    return this.adminService.resetAdminPassword(dto);
  }

  @GrpcMethod('AdminService', 'GetWallet')
  async getWallet(dto: any) {
    this.logger.log(`Received admin getWallet request: ${dto.walletId || 'default'}`);
    return this.adminService.getWallet(dto);
  }

  @GrpcMethod('AdminService', 'GetNotifications')
  async getNotifications(dto: any) {
    this.logger.log('Received getNotifications request');
    return this.adminService.getNotifications(dto);
  }

  @GrpcMethod('AdminService', 'GetActiveCustomerSessions')
  async getActiveCustomerSessions(dto:any) {
    this.logger.log('Received getActiveCustomerSessions request');
    return this.adminService.getActiveCustomerSessions(dto);
  }

  @GrpcMethod('AdminService', 'GetAllCustomerSearches')
  async getAllCustomerSearches(dto: {
    page: number; limit: number; customerId?: string; query?: string;
    propertyType?: string; location?: string; brokerCode?: string; brokerBrandName?: string;
    subCounty?: string; district?: string; minPrice?: number; maxPrice?: number;
    fromDate?: string; toDate?: string; lat?: number; lng?: number; radiusKm?: number;
  }) {
    this.logger.log('Received getAllCustomerSearches request');
    return this.adminService.getAllCustomerSearches(dto);
  }

  @GrpcMethod('AdminService', 'GetInvoices')
  async getInvoices(dto: any) {
    this.logger.log('Received getInvoices request');
    return this.adminService.getInvoices(dto);
  }

  @GrpcMethod('AdminService', 'DeleteInvoice')
  async deleteInvoice(dto: any) {
    this.logger.log(`Received deleteInvoice request: ${dto.invoiceId}`);
    return this.adminService.deleteInvoice(dto);
  }

  @GrpcMethod('AdminService', 'DeleteInvoices')
  async deleteInvoices(dto: any) {
    this.logger.log(`Received deleteInvoices request: ${(dto.invoiceIds || []).length} ids`);
    return this.adminService.deleteInvoices(dto);
  }

  @GrpcMethod('AdminService', 'GetBrokerCommissions')
  async getBrokerCommissions() {
    this.logger.log('Received getBrokerCommissions request');
    return this.adminService.getBrokerCommissions();
  }

  @GrpcMethod('AdminService', 'ApproveAllPendingVerifications')
  async approveAllPendingVerifications(dto: any) {
    this.logger.log('Received approveAllPendingVerifications request');
    return this.adminService.approveAllPendingVerifications(dto);
  }

  @GrpcMethod('AdminService', 'GetAllCustomers')
  async getAllCustomers(dto: any) {
    this.logger.log('Received getAllCustomers request');
    return this.adminService.getAllCustomers(dto);
  }

  @GrpcMethod('AdminService', 'GetTiers')
  async getTiers() {
    this.logger.log('Received getTiers request');
    return this.adminService.getTiers();
  }

  @GrpcMethod('AdminService', 'UpdateTierPrice')
  async updateTierPrice(dto: { tier: string; price: number }) {
    this.logger.log(`Received updateTierPrice request for ${dto.tier}`);
    return this.adminService.updateTierPrice(dto.tier, dto.price);
  }

  private toBroadcastRow(row: any) {
    return {
      id: String(row.id ?? ''),
      title: row.title ?? '',
      body: row.body ?? '',
      type: row.type ?? 'announcement',
      audience: row.audience ?? 'all',
      channelsJson: row.channelsJson ?? '[]',
      targetingJson: row.targetingJson ?? '[]',
      status: row.status ?? 'queued',
      recipientTotal: Number(row.recipientTotal ?? 0),
      sentCount: Number(row.sentCount ?? 0),
      failedCount: Number(row.failedCount ?? 0),
      skippedCount: Number(row.skippedCount ?? 0),
      countersJson: row.countersJson ?? '{}',
      dryRun: Boolean(row.dryRun),
      imageUrl: row.imageUrl ?? '',
      deepLink: row.deepLink ?? '',
      createdByEmail: row.createdByEmail ?? '',
      createdAt: row.createdAt ? new Date(row.createdAt).toISOString() : '',
      startedAt: row.startedAt ? new Date(row.startedAt).toISOString() : '',
      completedAt: row.completedAt ? new Date(row.completedAt).toISOString() : '',
    };
  }

  @GrpcMethod('AdminService', 'CreateNotificationBroadcast')
  async createBroadcast(dto: any) {
    this.logger.log(`Received create-broadcast request audience=${dto?.audience} dryRun=${dto?.dryRun}`);
    let targets: { customers?: string[]; brokers?: string[] } = {};
    if (typeof dto?.targetingJson === 'string' && dto.targetingJson) {
      try {
        targets = JSON.parse(dto.targetingJson);
      } catch {
        targets = {};
      }
    } else if (dto?.targets && typeof dto.targets === 'object') {
      targets = dto.targets;
    }
    let channels: string[] = [];
    if (typeof dto?.channelsJson === 'string' && dto.channelsJson) {
      try {
        const parsed = JSON.parse(dto.channelsJson);
        channels = Array.isArray(parsed) ? parsed.map(String) : [];
      } catch {
        channels = [];
      }
    } else if (Array.isArray(dto?.channels)) {
      channels = dto.channels.map(String);
    }

    const result = await this.broadcasts.createBroadcast({
      ...dto,
      targets,
      channels,
      async: Boolean(dto.runAsync ?? dto.async),
    });
    return {
      success: result.success,
      broadcastId: result.id,
      recipients: result.recipients,
      channelsJson: JSON.stringify(result.channels),
      delivered: result.delivered,
      partial: result.partial,
      failed: result.failed,
      skipped: result.skipped,
      asyncMode: result.async,
      itemsJson: JSON.stringify(result.items),
    };
  }

  @GrpcMethod('AdminService', 'GetNotificationBroadcasts')
  async getBroadcasts(dto: { page?: number; limit?: number; status?: string }) {
    const result = await this.broadcasts.listBroadcasts(dto ?? {});
    return { broadcasts: result.broadcasts.map((row) => this.toBroadcastRow(row)), total: result.total, page: result.page, limit: result.limit };
  }

  @GrpcMethod('AdminService', 'GetNotificationBroadcast')
  async getBroadcast(dto: { id?: string; page?: number; limit?: number; status?: string }) {
    const result = await this.broadcasts.getBroadcast(String(dto?.id ?? ''), dto ?? {});
    return {
      broadcast: this.toBroadcastRow(result.broadcast),
      recipients: result.recipients.map((row) => ({
        id: row.id,
        recipientKey: row.recipientKey,
        recipientType: row.recipientType,
        name: row.name,
        email: row.email,
        phone: row.phone,
        status: row.status,
        attemptCount: row.attemptCount,
        lastError: row.lastError,
        channelsJson: row.channelsJson,
        dispatchedAt: row.dispatchedAt ? new Date(row.dispatchedAt).toISOString() : '',
      })),
      total: result.total,
      page: result.page,
      limit: result.limit,
      breakdownJson: JSON.stringify(result.breakdown),
    };
  }

  @GrpcMethod('AdminService', 'CancelNotificationBroadcast')
  async cancelBroadcast(dto: { id?: string }) {
    return this.broadcasts.cancelBroadcast(String(dto?.id ?? ''));
  }

  @GrpcMethod('AdminService', 'RetryNotificationBroadcast')
  async retryBroadcast(dto: { id?: string }) {
    return this.broadcasts.retryBroadcast(String(dto?.id ?? ''));
  }

  @GrpcMethod('AdminService', 'RunBroadcastPipeline')
  async runBroadcastPipeline() {
    const summary = await this.broadcasts.tick();
    return { success: true, summaryJson: JSON.stringify(summary) };
  }
}
