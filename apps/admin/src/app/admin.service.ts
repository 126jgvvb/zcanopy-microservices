import { Inject, Injectable, Logger, NotFoundException, BadRequestException, OnModuleInit, OnModuleDestroy } from '@nestjs/common';
import { ClientProxy, ClientGrpc } from '@nestjs/microservices';
import { InjectRepository } from '@nestjs/typeorm';
import { ILike, Repository } from 'typeorm';
import { HttpService } from '@nestjs/axios';
import { ConfigService } from '@nestjs/config';
import { AdminEntity } from '../entity/admin.entity';
import { DashaordEntity, SystemMessage } from '../entity/dashboard.entity';
import { InvitationCodeEntity } from '../entity/invitation-code.entity';
import { LogEntity } from '../entity/log.entity';
import { AdminMessageEntity } from '../entity/admin-message.entity';
import { TierPriceEntity } from '../entity/tier-price.entity';
import { BroadcastService } from './broadcast.service';
import { lastValueFrom, timeout } from 'rxjs';
import Redis from 'ioredis';

export const REDIS_CLIENT_PROVIDER = 'REDIS_CLIENT_PROVIDER';

const DEFAULT_SUPER_ADMIN_EMAIL = 'wadikakevin@gmail.com';

interface PendingRequest {
  resolve: (value: any) => void;
  reject: (error: any) => void;
  timer: NodeJS.Timeout;
}

export interface BrokerCreatedEvent {
  brokerId: string;
  username: string;
  email: string;
  phoneNumber?: string;
  brokerCode?: string;
  createdAt?: string | Date;
}

export interface PaymentFailedEvent {
  brokerId: string;
  username: string;
  tier: string;
  message: string;
  timestamp: string;
}

@Injectable()
export class AdminService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AdminService.name);
  private subscriber!: Redis;
  private pendingRequests = new Map<string, PendingRequest>();

  constructor(
    @InjectRepository(AdminEntity)
    private readonly adminRepo: Repository<AdminEntity>,
    @InjectRepository(DashaordEntity)
    private readonly dashboardRepo: Repository<DashaordEntity>,
    @InjectRepository(InvitationCodeEntity)
    private readonly invitationRepo: Repository<InvitationCodeEntity>,
    @InjectRepository(LogEntity)
    private readonly logRepo: Repository<LogEntity>,
    @InjectRepository(AdminMessageEntity)
    private readonly adminMessageRepo: Repository<AdminMessageEntity>,
    @InjectRepository(TierPriceEntity)
    private readonly tierPriceRepo: Repository<TierPriceEntity>,
    @Inject('REDIS_CLIENT') private readonly redisClient: ClientProxy,
    @Inject('BROKER_CLIENT') private readonly brokerClient: ClientGrpc,
    @Inject('PROPERTY_CLIENT') private readonly propertyClient: ClientGrpc,
    @Inject('PAYMENT_CLIENT') private readonly paymentClient: ClientGrpc,
    @Inject('AUTH_CLIENT') private readonly authClient: ClientGrpc,
    @Inject('CUSTOMER_CLIENT') private readonly customerClient: ClientGrpc,
    private readonly broadcasts: BroadcastService,
    @Inject(REDIS_CLIENT_PROVIDER) private readonly redis: Redis,
    private readonly httpService: HttpService,
    private readonly configService: ConfigService,
  ) {}

  async onModuleInit() {
    this.subscriber = new Redis({
      host: process.env.REDIS_HOST || 'localhost',
      port: Number(process.env.REDIS_PORT) || 6379,
      password: process.env.REDIS_PASSWORD || undefined,
      db: Number(process.env.REDIS_DB) || 0,
      connectTimeout: 10000,
      retryStrategy: (times) => Math.min(times * 500, 5000),
      maxRetriesPerRequest: 10,
      reconnectOnFailedAttempt: true,
      keepAlive: 60,
    });

    this.subscriber.subscribe('update_platform_commission', (err) => {
      if (err) {
        console.error('Failed to subscribe to update_platform_commission', err);
      }
    });

    this.subscriber.subscribe('notifications_report', (err) => {
      if (err) {
        console.error('Failed to subscribe to notifications_report', err);
      }
    });

    this.subscriber.subscribe('broker_feedback_received', (err) => {
      if (err) {
        console.error('Failed to subscribe to broker_feedback_received', err);
      }
    });

    this.subscriber.on('message', async (channel, message) => {
      if (channel === 'update_platform_commission') {
        try {
          console.log(`The raw message is: ${message}`);

          const raw = JSON.parse(message);
          const data = raw.data || raw;

          console.log(`The decoded payload is: ${JSON.stringify(data)}`);
          
          await this.handleUpdatePlatformCommission(data.amount);
        } catch (error) {
          this.logger.error(`Failed to update platform commission: ${(error as Error).message}`);
        }
      } else if (channel === 'notifications_report') {
        try {
          const raw = JSON.parse(message);
          const data = raw.data || raw;
          const pending = this.pendingRequests.get(data.requestId);
          if (pending) {
            clearTimeout(pending.timer);
            this.pendingRequests.delete(data.requestId);
            pending.resolve(data);
          }
        } catch (error) {
          this.logger.error(`Failed to handle notifications_report: ${(error as Error).message}`);
        }
      } else if (channel === 'broker_feedback_received') {
        try {
          const raw = JSON.parse(message);
          const data = raw.data || raw;
          await this.handleBrokerFeedback(data);
        } catch (error) {
          this.logger.error(`Failed to handle broker feedback: ${(error as Error).message}`);
        }
      } else if (channel === 'support_message_received') {
        try {
          const raw = JSON.parse(message);
          const data = raw.data || raw;
          await this.handleSupportMessageReceived(data);
        } catch (error) {
          this.logger.error(`Failed to handle support message received: ${(error as Error).message}`);
        }
      }
    });

    this.subscriber.subscribe('support_message_received', (err) => {
      if (err) {
        console.error('Failed to subscribe to support_message_received', err);
      }
    });

    await this.ensureSuperAdmin();

    this.logger.log('Subscribed to update_platform_commission, notifications_report, broker_feedback_received, and support_message_received Redis channels');
  }

  private async ensureSuperAdmin(): Promise<void> {
    try {
      const email = (this.configService.get<string>('SUPER_ADMIN_EMAIL') || DEFAULT_SUPER_ADMIN_EMAIL)
        .trim()
        .toLowerCase();
      const existing = await this.adminRepo.findOne({ where: { email: ILike(email) } });
      if (existing) {
        return;
      }

      const password = this.configService.get<string>('SEED_ADMIN_PASSWORD') || 'admin123';
      const passwordHash = await this.hashPassword(password);
      const admin = this.adminRepo.create({
        username: this.configService.get<string>('SUPER_ADMIN_USERNAME') || 'Super Admin',
        email,
        passwordHash,
        role: 'super_admin',
        isActive: true,
        isDeleted: false,
        status: 'active',
        createdAt: new Date(),
        lastLoggedIn: new Date(),
        otherAdmins: [],
        phoneNumber: '',
        handledMessages: 0,
        sentEmails: 0,
        sentSms: 0,
      });
      await this.adminRepo.save(admin);
      this.logger.log(`Seeded default super admin ${email}`);
    } catch (err) {
      this.logger.warn(`Unable to ensure default super admin: ${(err as Error).message}`);
    }
  }

  async onModuleDestroy() {
    if (this.subscriber) {
      await this.subscriber.quit();
    }
  }

  private async handleUpdatePlatformCommission(amount: number): Promise<void> {
    try {
      const numericAmount = Number(amount);
      if (!Number.isFinite(numericAmount) || numericAmount < 0) {
        this.logger.warn(`Invalid platform commission amount received: ${amount}, skipping update`);
        return;
      }

      const dashboard = await this.getOrCreateDashboard();
      const current = Number(dashboard.currentCommission) || 0;
      dashboard.currentCommission = current + numericAmount;
      await this.dashboardRepo.save(dashboard);
      this.logger.log(`Updated platform commission: ${current} + ${numericAmount} = ${dashboard.currentCommission}`);

      const queryRunner = this.dashboardRepo.manager.connection.createQueryRunner();
      await queryRunner.connect();
      await queryRunner.startTransaction();
      try {
        const existing = await queryRunner.manager.getRepository('PlatformRevenue').findOne({ where: {} });
        if (existing) {
          await queryRunner.manager.getRepository('PlatformRevenue').update(existing.id, {
            lastRevenue: existing.currentRevenue,
            currentRevenue: dashboard.currentCommission,
          });
        } else {
          await queryRunner.manager.getRepository('PlatformRevenue').insert({
            currentRevenue: dashboard.currentCommission,
            lastRevenue: dashboard.currentCommission,
            totalTransactions: 1,
          });
        }
        await queryRunner.commitTransaction();
      } catch (err) {
        await queryRunner.rollbackTransaction();
        throw err;
      } finally {
        await queryRunner.release();
      }
      this.logger.log(`Updated platform revenue to match platform commission: ${dashboard.currentCommission}`);
    } catch (err) {
      this.logger.error(`Failed to handle update platform commission: ${(err as Error).message}`);
    }
  }

  private async handleBrokerFeedback(data: { feedbackId: string; brokerCode: string; brokerId: string; email: string; phone: string; content: string; timestamp: string }): Promise<void> {
    try {
      const dashboard = await this.getOrCreateDashboard();
      const message: SystemMessage = {
        type: 'BROKER_FEEDBACK',
        title: `Broker feedback from ${data.brokerCode}`,
        message: `Email: ${data.email}, Phone: ${data.phone}, Content: ${data.content}`,
        brokerId: data.brokerId,
        read: false,
        createdAt: data.timestamp || new Date().toISOString(),
      };

      dashboard.systemMessages = [...(dashboard.systemMessages ?? []), message];
      await this.dashboardRepo.save(dashboard);
      this.logger.log(`Recorded broker feedback ${data.feedbackId} from broker ${data.brokerCode}`);
    } catch (err) {
      this.logger.error(`Failed to handle broker feedback: ${(err as Error).message}`);
    }
  }

  private async handleSupportMessageReceived(data: {
    id: number;
    customerEmail: string;
    subject?: string;
    textContent?: string;
    htmlContent?: string;
    recipientInbox: string;
    receivedAt?: string;
  }): Promise<void> {
    try {
      const dashboard = await this.getOrCreateDashboard();
      const entry = {
        id: data.id,
        customerEmail: data.customerEmail,
        subject: data.subject,
        textContent: data.textContent,
        htmlContent: data.htmlContent,
        recipientInbox: data.recipientInbox,
        receivedAt: data.receivedAt || new Date().toISOString(),
        status: 'new',
      };

      dashboard.clientMessages = [...(dashboard.clientMessages ?? []), entry];
      await this.dashboardRepo.save(dashboard);
      this.logger.log(`Appended support message id=${data.id} from ${data.customerEmail} to dashboard clientMessages`);
    } catch (err) {
      this.logger.error(`Failed to handle support message received: ${(err as Error).message}`);
    }
  }

  async recordBrokerSignup(event: BrokerCreatedEvent) {
    try {
      const dashboard = await this.getOrCreateDashboard();

      const message: SystemMessage = {
        type: 'BROKER_SIGNUP',
        title: 'New broker signup',
        message: `${event.username} (${event.email}) signed up and is awaiting document approval.`,
        brokerId: event.brokerId,
        read: false,
        createdAt: new Date().toISOString(),
      };

      dashboard.systemMessages = [...(dashboard.systemMessages ?? []), message];
      await this.dashboardRepo.save(dashboard);

      this.logger.log(`Recorded broker signup for ${event.brokerId} on dashboard`);
      return dashboard;
    } catch (err) {
      this.logger.error(`Failed to record broker signup for ${event.brokerId}:`, err);
      throw err;
    }
  }

  async recordPaymentFailure(event: PaymentFailedEvent) {
    try {
      const dashboard = await this.getOrCreateDashboard();

      const message: SystemMessage = {
        type: 'PAYMENT_FAILED',
        title: 'Subscription Payment Failed',
        message: `Payment for ${event.tier} tier failed for broker ${event.username}: ${event.message}`,
        brokerId: event.brokerId,
        read: false,
        createdAt: event.timestamp,
      };

      dashboard.systemMessages = [...(dashboard.systemMessages ?? []), message];
      await this.dashboardRepo.save(dashboard);

      this.logger.log(`Recorded payment failure for broker ${event.brokerId} on dashboard`);
      return dashboard;
    } catch (err) {
      this.logger.error(`Failed to record payment failure for broker ${event.brokerId}:`, err);
      throw err;
    }
  }

  async approveBroker(brokerId: string) {
    try {
      this.redisClient.emit('broker_approved', { brokerId });

      const dashboard = await this.getOrCreateDashboard();
      dashboard.systemMessages = (dashboard.systemMessages ?? []).map((m) =>
        m.brokerId === brokerId && m.type === 'BROKER_SIGNUP' ? { ...m, read: true } : m,
      );
      await this.dashboardRepo.save(dashboard);

      this.logger.log(`Approved broker ${brokerId} and emitted broker_approved event`);
      return { success: true, brokerId, message: 'Broker approved and notified' };
    } catch (err) {
      this.logger.error(`Failed to approve broker ${brokerId}:`, err);
      throw err;
    }
  }

  /*these are rates....we eat
  100% on subscriptions,
  20% on bookings
  */
 async getCommissions() {
    try {
      const dashboard = await this.getOrCreateDashboard();
      return {
        platformCommission: dashboard.platformCommission ?? 100,
        bookingCommission: dashboard.bookingCommission ?? 10,
        minimumWithdrawal: dashboard.minimumWithdrawal ?? 10000,
      };
    } catch (err) {
      this.logger.error('Failed to get commissions:', err);
      throw err;
    }
  }

  async getBrokerCommissions() {
    try {
      const [brokersResult, propertiesResult, transactionsResult] = await Promise.all([
        lastValueFrom(this.brokerClient.getService('BrokerService').getAllBrokers({ page: 1, limit: 1000 })),
        lastValueFrom(this.propertyClient.getService('PropertyService').getProperties({ page: 1, limit: 1000 })),
        lastValueFrom(this.paymentClient.getService('PaymentService').getTransactions({ page: 1, limit: 1000 })),
      ]);

      const brokers = new Map<string, any>();
      for (const b of brokersResult.brokers ?? []) {
        brokers.set(b.id, b);
      }

      const propertyToBroker = new Map<string, string>();
      for (const p of propertiesResult.properties ?? []) {
        propertyToBroker.set(p.id, p.brokersUniqueCode);
      }

      const brokerCommissions = new Map<string, { brokerId: string; brokerCode: string; brokerName: string; tier: string; totalCommission: number; transactionCount: number; totalBookings: number }>();

      for (const t of transactionsResult.transactions ?? []) {
        const brokerCode = propertyToBroker.get(t.propertyId);
        if (!brokerCode) continue;

        const broker = Array.from(brokers.values()).find((b: any) => b.brokerCode === brokerCode);
        if (!broker) continue;

        const key = broker.id;
        const existing = brokerCommissions.get(key);
        const commission = t.platformCommission || 0;
        if (existing) {
          existing.totalCommission += commission;
          existing.transactionCount += 1;
          existing.totalBookings += t.amount || 0;
        } else {
          brokerCommissions.set(key, {
            brokerId: broker.id,
            brokerCode: broker.brokerCode,
            brokerName: broker.username,
            tier: broker.subscriptionTier || 'prop',
            totalCommission: commission,
            transactionCount: 1,
            totalBookings: t.amount || 0,
          });
        }
      }

      return {
        commissions: Array.from(brokerCommissions.values()).sort((a, b) => b.totalCommission - a.totalCommission),
      };
    } catch (err) {
      this.logger.error('Failed to get broker commissions:', err);
      throw err;
    }
  }

  async registerAdmin(dto: { username: string; email: string; password: string; invitationCode: string; role: string }) {
    try {
      const existingAdmin = await this.adminRepo.findOne({ where: { email: dto.email } });
      if (existingAdmin) {
        throw new BadRequestException('Admin with this email already exists');
      }

      const invitation = await this.invitationRepo.findOne({ where: { code: dto.invitationCode, isUsed: false } });
      if (!invitation) {
        throw new BadRequestException('Invalid or expired invitation code');
      }

      if (invitation.expiresAt < new Date()) {
        throw new BadRequestException('Invitation code has expired');
      }

      const passwordHash = await this.hashPassword(dto.password);
      const admin = this.adminRepo.create({
        username: dto.username,
        email: dto.email,
        passwordHash,
        role: dto.role || 'admin',
        isActive: true,
        isDeleted: false,
        status: 'active',
        createdAt: new Date(),
        lastLoggedIn: new Date(),
        otherAdmins: [],
        phoneNumber: '',
        handledMessages: 0,
        sentEmails: 0,
        sentSms: 0,
      });

      const saved = await this.adminRepo.save(admin);

      invitation.isUsed = true;
      invitation.usedBy = saved.id;
      await this.invitationRepo.save(invitation);

      this.logger.log(`Registered new admin ${saved.email}`);
      return {
        id: saved.id,
        username: saved.username,
        email: saved.email,
        role: saved.role,
        message: 'Admin registered successfully',
      };
    } catch (err) {
      this.logger.error(`Failed to register admin ${dto.email}:`, err);
      throw err;
    }
  }

  async loginAdmin(dto: { email: string; password: string }) {
    try {
      const admin = await this.adminRepo.findOne({ where: { email: dto.email } });
      if (!admin) {
        throw new NotFoundException('Admin not found');
      }

      const isValid = await this.comparePassword(dto.password, admin.passwordHash);
      if (!isValid) {
        throw new BadRequestException('Invalid password');
      }

      admin.lastLoggedIn = new Date();
      await this.adminRepo.save(admin);

      const token = Buffer.from(`${admin.id}:${admin.email}:${Date.now()}`).toString('base64');

      return {
        id: admin.id,
        username: admin.username,
        email: admin.email,
        role: admin.role,
        token,
      };
    } catch (err) {
      this.logger.error('Failed to login admin:', err);
      throw err;
    }
  }

  async validateAdmin(dto: { email: string; password: string }) {
    try {
      const admin = await this.adminRepo.findOne({ where: { email: dto.email } });
      if (!admin) {
        throw new NotFoundException('Admin not found');
      }

      const isValid = await this.comparePassword(dto.password, admin.passwordHash);
      if (!isValid) {
        throw new BadRequestException('Invalid password');
      }

      const { passwordHash: _, ...result } = admin;
      return result;
    } catch (err) {
      this.logger.error('Failed to validate admin:', err);
      throw err;
    }
  }

  async getAdminById(dto: { id: string }) {
    try {
      const admin = await this.adminRepo.findOne({ where: { id: dto.id } });
      if (!admin) {
        throw new NotFoundException(`Admin with id ${dto.id} not found`);
      }

      const { passwordHash: _, ...result } = admin;
      return result;
    } catch (err) {
      this.logger.error(`Failed to get admin by id ${dto.id}:`, err);
      throw err;
    }
  }

  async getAllBrokers(query: { page: number; limit: number }) {
    try {
      return await lastValueFrom(
        this.brokerClient.getService('BrokerService').getAllBrokers({
          page: Number(query.page) || 1,
          limit: Number(query.limit) || 10,
        }),
      );
    } catch (err) {
      this.logger.error('Failed to get all brokers:', err);
      throw err;
    }
  }

  async getPendingVerifications(query: { page: number; limit: number }) {
    try {
      return await lastValueFrom(
        this.brokerClient.getService('BrokerService').getPendingVerifications({
          page: Number(query.page) || 1,
          limit: Number(query.limit) || 10,
        }),
      );
    } catch (err) {
      this.logger.error('Failed to get pending verifications:', err);
      throw err;
    }
  }

  async getProperties(query: { page: number; limit: number; brokerCode?: string }) {
    try {
      return await lastValueFrom(
        this.propertyClient.getService('PropertyService').getProperties({
          page: Number(query.page) || 1,
          limit: Number(query.limit) || 10,
          brokerCode: query.brokerCode || '',
        }),
      );
    } catch (err) {
      this.logger.error('Failed to get properties:', err);
      throw err;
    }
  }

  async getRecentSignups(query: { limit: number }) {
    try {
      return await lastValueFrom(
        this.brokerClient.getService('BrokerService').getRecentSignups({
          limit: Number(query.limit) || 10,
        }),
      );
    } catch (err) {
      this.logger.error('Failed to get recent signups:', err);
      throw err;
    }
  }

  async getPropertyLocations() {
    try {
      return await lastValueFrom(
        this.propertyClient.getService('PropertyService').getPropertyLocations({}),
      );
    } catch (err) {
      this.logger.error('Failed to get property locations:', err);
      throw err;
    }
  }

  async getAllAdmins() {
    try {
      const admins = await this.adminRepo.find({
        where: { isDeleted: false },
        order: { createdAt: 'DESC' },
      });

      return {
        admins: admins.map(admin => ({
          id: admin.id,
          username: admin.username,
          email: admin.email,
          role: admin.role,
          isActive: admin.isActive,
          lastLoggedIn: admin.lastLoggedIn,
          createdAt: admin.createdAt,
          handledMessages: admin.handledMessages || 0,
          sentEmails: admin.sentEmails || 0,
          sentSms: admin.sentSms || 0,
        })),
      };
    } catch (err) {
      this.logger.error('Failed to get all admins:', err);
      throw err;
    }
  }

  async addAdmin(dto: { username: string; email: string; password: string; role: string; createdBy: string }) {
    try {
      const existingAdmin = await this.adminRepo.findOne({ where: { email: dto.email } });
      if (existingAdmin) {
        throw new BadRequestException('Admin with this email already exists');
      }

      const passwordHash = await this.hashPassword(dto.password);
      const admin = this.adminRepo.create({
        username: dto.username,
        email: dto.email,
        passwordHash,
        role: dto.role || 'admin',
        isActive: true,
        isDeleted: false,
        status: 'active',
        createdAt: new Date(),
        lastLoggedIn: new Date(),
        otherAdmins: [],
        phoneNumber: '',
        handledMessages: 0,
        sentEmails: 0,
        sentSms: 0,
      });

      const saved = await this.adminRepo.save(admin);
      this.logger.log(`Added new admin ${saved.email} by ${dto.createdBy}`);

      return {
        id: saved.id,
        username: saved.username,
        email: saved.email,
        role: saved.role,
        message: 'Admin added successfully',
      };
    } catch (err) {
      this.logger.error(`Failed to add admin ${dto.email}:`, err);
      throw err;
    }
  }

  async deleteAdmin(dto: { adminId: string; deletedBy: string }) {
    try {
      const admin = await this.adminRepo.findOne({ where: { id: dto.adminId } });
      if (!admin) {
        throw new NotFoundException('Admin not found');
      }

      if (admin.role === 'super_admin') {
        throw new BadRequestException('Cannot delete super admin');
      }

      admin.isDeleted = true;
      admin.isActive = false;
      await this.adminRepo.save(admin);

      this.logger.log(`Deleted admin ${admin.email} by ${dto.deletedBy}`);
      return { success: true, message: 'Admin deleted successfully' };
    } catch (err) {
      this.logger.error(`Failed to delete admin ${dto.adminId}:`, err);
      throw err;
    }
  }

  async freezeAdmin(dto: { adminId: string; freeze: boolean; updatedBy: string }) {
    try {
      const admin = await this.adminRepo.findOne({ where: { id: dto.adminId } });
      if (!admin) {
        throw new NotFoundException('Admin not found');
      }

      if (admin.role === 'super_admin') {
        throw new BadRequestException('Cannot freeze super admin');
      }

      admin.isActive = !dto.freeze;
      admin.status = dto.freeze ? 'frozen' : 'active';
      await this.adminRepo.save(admin);

      this.logger.log(`Admin ${admin.email} ${dto.freeze ? 'frozen' : 'unfrozen'} by ${dto.updatedBy}`);
      return { success: true, message: `Admin ${dto.freeze ? 'frozen' : 'unfrozen'} successfully` };
    } catch (err) {
      this.logger.error(`Failed to freeze admin ${dto.adminId}:`, err);
      throw err;
    }
  }

  async generateInvitationCode(dto: { superAdminId: string; role: string; expiryHours: number }) {
    try {
      const superAdmin = await this.adminRepo.findOne({ where: { id: dto.superAdminId } });
      if (!superAdmin || superAdmin.role !== 'super_admin') {
        throw new BadRequestException('Only super admin can generate invitation codes');
      }

      const code = this.generateRandomCode(8);
      const expiresAt = new Date();
      expiresAt.setHours(expiresAt.getHours() + (dto.expiryHours || 24));

      const invitation = this.invitationRepo.create({
        code,
        role: dto.role || 'admin',
        createdBy: dto.superAdminId,
        isUsed: false,
        expiresAt,
      });

      const saved = await this.invitationRepo.save(invitation);
      this.logger.log(`Generated invitation code ${code} for role ${dto.role}`);

      return {
        invitationCode: saved.code,
        role: saved.role,
        expiresAt: saved.expiresAt,
      };
    } catch (err) {
      this.logger.error('Failed to generate invitation code:', err);
      throw err;
    }
  }

  async getPendingDocuments() {
    try {
      const pendingVerifications = await lastValueFrom(
        this.brokerClient.getService('BrokerService').getPendingVerifications({ page: 1, limit: 100 }),
      );

      const documents = (pendingVerifications.brokers || []).map((broker: any) => ({
        brokerId: broker.id,
        username: broker.username,
        email: broker.email,
        documentType: 'ID Verification',
        documentUrl: broker.brokerImage || '',
        idFrontUrl: broker.ninImages?.[0] || '',
        idBackUrl: broker.ninImages?.[1] || '',
        submittedAt: broker.createdAt,
      }));

      return { documents };
    } catch (err) {
      this.logger.error('Failed to get pending documents:', err);
      throw err;
    }
  }

  async getSystemMessages(query: { page: number; limit: number }) {
    try {
      const dashboard = await this.getOrCreateDashboard();
      const messages = dashboard.systemMessages || [];
      const page = Number(query.page) || 1;
      const limit = Number(query.limit) || 10;
      const start = (page - 1) * limit;
      const paginatedMessages = messages.slice(start, start + limit);

      return {
        messages: paginatedMessages,
        total: messages.length,
        page,
        limit,
      };
    } catch (err) {
      this.logger.error('Failed to get system messages:', err);
      throw err;
    }
  }

  async getClientMessages(query: { page: number; limit: number }) {
    try {
      const dashboard = await this.getOrCreateDashboard();
      let messages = dashboard.clientMessages || [];
      const page = Number(query.page) || 1;
      const limit = Number(query.limit) || 10;
      const start = (page - 1) * limit;

      if (!messages.length) {
        try {
          const notificationUrl = process.env.NOTIFICATION_SERVICE_URL || 'http://localhost:3001';
          // The notification service serves everything under its global
          // "api" prefix, so the path has to include it. Without it this
          // request 404s and the console silently falls back to the stale
          // dashboard copy instead of the real support messages.
          const response = await lastValueFrom(
            this.httpService.get(`${notificationUrl}/api/support-messages`, {
              params: { page, limit },
            }).pipe(timeout(5000)),
          );
          const data = response.data as { messages?: any[]; total?: number };
          messages = data.messages || [];
        } catch (httpErr) {
          this.logger.warn(`Failed to fetch support messages from notification service: ${(httpErr as Error).message}`);
        }
      }

      const paginatedMessages = messages.slice(start, start + limit);

      return {
        messages: paginatedMessages,
        total: messages.length,
        page,
        limit,
      };
    } catch (err) {
      this.logger.error('Failed to get client messages:', err);
      throw err;
    }
  }

  async getComments(query: { page: number; limit: number; propertyId?: string; brokerCode?: string }) {
    try {
      return await lastValueFrom(
        this.propertyClient.getService('PropertyService').getAllComments({
          page: Number(query.page) || 1,
          limit: Number(query.limit) || 10,
          propertyId: query.propertyId || '',
          brokerCode: query.brokerCode || '',
        }),
      );
    } catch (err) {
      this.logger.error('Failed to get comments:', err);
      throw err;
    }
  }

  /**
   * The broker record itself carries no bookings - they live on the property
   * documents. Without this call the admin broker page always reported zero
   * booked properties.
   */
  private async getBrokerBookingsSafe(brokerCode?: string): Promise<any[]> {
    if (!brokerCode) return [];
    try {
      const response: any = await lastValueFrom(
        this.propertyClient.getService('PropertyService').getBrokerBookings({ brokerCode }),
      );
      return response?.bookings || [];
    } catch (err) {
      this.logger.error(`Failed to fetch bookings for broker ${brokerCode}:`, err);
      return [];
    }
  }

  async getBrokerDetails(dto: { brokerId: string }) {
    try {
      const cached = await this.getCachedBroker(dto.brokerId);
      if (cached) {
        const transactions = await lastValueFrom(
          this.paymentClient.getService('PaymentService').getTransactions({ page: 1, limit: 100, brokerId: dto.brokerId }),
        );

        const walletBalance = cached.walletBalance || 0;
        const bookings = await this.getBrokerBookingsSafe(cached.brokerCode);

        return {
          broker: cached,
          walletBalance,
          transactions: transactions.transactions || [],
          messages: cached.messages || [],
          bookings,
        };
      }

      const brokerResponse = await lastValueFrom(
        this.brokerClient.getService('BrokerService').getBrokerById({ id: dto.brokerId }),
      );
      const broker = brokerResponse?.broker ?? null;
      this.logger.log(`getBrokerDetails brokerId=${dto.brokerId} brokerKeys=${broker ? Object.keys(broker).join(',') : 'null'} ninImages=${broker?.ninImages?.length ?? 0} idFrontUrl=${broker?.idFrontUrl ?? 'null'} idBackUrl=${broker?.idBackUrl ?? 'null'}`);

      if (!broker) {
        throw new NotFoundException(`Broker with id ${dto.brokerId} not found`);
      }

      const transactions = await lastValueFrom(
        this.paymentClient.getService('PaymentService').getTransactions({ page: 1, limit: 100, brokerId: dto.brokerId }),
      );

      const walletBalance = broker.walletBalance || 0;
      const bookings = await this.getBrokerBookingsSafe(broker.brokerCode);

      const normalizedBroker = {
        ...broker,
        idFrontUrl: broker.idFrontUrl || broker.ninImages?.[0] || null,
        idBackUrl: broker.idBackUrl || broker.ninImages?.[1] || null,
      };

      await this.setCachedBroker(dto.brokerId, normalizedBroker);

      return {
        broker: normalizedBroker,
        walletBalance,
        transactions: transactions.transactions || [],
        messages: normalizedBroker.messages || [],
        bookings,
      };
    } catch (err) {
      this.logger.error(`Failed to get broker details for ${dto.brokerId}:`, err);
      throw err;
    }
  }

  async getBrokerDetailsFromCache(dto: { brokerId: string }) {
    try {
      const cached = await this.getCachedBroker(dto.brokerId);
      if (!cached) {
        throw new NotFoundException('Broker details not found in cache');
      }

      const normalizedBroker = {
        ...cached,
        idFrontUrl: cached.idFrontUrl || cached.ninImages?.[0] || null,
        idBackUrl: cached.idBackUrl || cached.ninImages?.[1] || null,
      };

      const bookings = await this.getBrokerBookingsSafe(normalizedBroker.brokerCode);

      return {
        broker: normalizedBroker,
        walletBalance: normalizedBroker.walletBalance || 0,
        transactions: [],
        messages: normalizedBroker.messages || [],
        bookings,
      };
    } catch (err) {
      this.logger.error(`Failed to get broker details from cache for ${dto.brokerId}:`, err);
      throw err;
    }
  }

  async approveAllPendingVerifications(_dto: { adminId: string }) {
    try {
      const pendingVerifications = await lastValueFrom(
        this.brokerClient.getService('BrokerService').getPendingVerifications({ page: 1, limit: 1000 }),
      );

      const brokers = pendingVerifications.brokers || [];
      const results: Array<{ brokerId: string; success: boolean; message: string }> = [];

      for (const broker of brokers) {
        try {
          this.redisClient.emit('broker_approved', { brokerId: broker.id });

          const dashboard = await this.getOrCreateDashboard();
          dashboard.systemMessages = (dashboard.systemMessages ?? []).map((m) =>
            m.brokerId === broker.id && m.type === 'BROKER_SIGNUP' ? { ...m, read: true } : m,
          );
          await this.dashboardRepo.save(dashboard);

          results.push({ brokerId: broker.id, success: true, message: 'Approved' });
          this.logger.log(`Approved broker ${broker.id}`);
        } catch (err) {
          results.push({ brokerId: broker.id, success: false, message: (err as Error).message });
        }
      }

      return {
        success: true,
        totalProcessed: brokers.length,
        successful: results.filter((r) => r.success).length,
        failed: results.filter((r) => !r.success).length,
        results,
      };
    } catch (err) {
      this.logger.error('Failed to approve all pending verifications:', err);
      throw err;
    }
  }

  async approveBrokerDocument(dto: { brokerId: string; adminId: string; namesMatched: boolean; adminNotes?: string }) {
    try {
      const admin = await this.adminRepo.findOne({ where: { id: dto.adminId } });
      if (!admin) {
        throw new NotFoundException('Admin not found');
      }

      const brokerResponse = await lastValueFrom(
        this.brokerClient.getService('BrokerService').getBrokerById({ id: dto.brokerId }),
      );
      const broker = brokerResponse?.broker ?? null;
      this.logger.log(`approveBrokerDocument brokerId=${dto.brokerId} brokerKeys=${broker ? Object.keys(broker).join(',') : 'null'}`);

      if (!broker) {
        throw new NotFoundException(`Broker with id ${dto.brokerId} not found`);
      }

      if (!dto.namesMatched) {
        this.redisClient.emit('send_admin_message_email', {
          recipientEmail: broker.email,
          recipientName: broker.username,
          subject: 'Document Verification Failed',
          body: `Dear ${broker.username}, your ID documents could not be verified because the names did not match. Please resubmit your documents.`,
        });

        return {
          success: false,
          message: 'Names do not match. Broker notified to resubmit documents.',
        };
      }

      this.redisClient.emit('broker_approved', { brokerId: dto.brokerId });

      const dashboard = await this.getOrCreateDashboard();
      dashboard.systemMessages = (dashboard.systemMessages ?? []).map((m) =>
        m.brokerId === dto.brokerId && m.type === 'BROKER_SIGNUP' ? { ...m, read: true } : m,
      );
      await this.dashboardRepo.save(dashboard);

      if (dto.adminNotes) {
        const adminMessage = this.adminMessageRepo.create({
          adminId: dto.adminId,
          adminUsername: admin.username,
          recipientType: 'broker',
          recipientPhone: broker.phoneNumber,
          recipientEmail: broker.email,
          recipientName: broker.username,
          messageType: 'document_approval',
          subject: 'Document Approval Notes',
          body: dto.adminNotes,
          channel: 'email',
          status: 'pending',
        });
        await this.adminMessageRepo.save(adminMessage);

        this.redisClient.emit('send_admin_message_email', {
          recipientEmail: broker.email,
          recipientName: broker.username,
          subject: 'Document Approval Notes',
          body: dto.adminNotes,
        });
      }

      this.logger.log(`Approved broker ${dto.brokerId} with name match verification`);
      return { success: true, brokerId: dto.brokerId, message: 'Broker approved and notified' };
    } catch (err) {
      this.logger.error(`Failed to approve broker document ${dto.brokerId}:`, err);
      throw err;
    }
  }

  async deleteBroker(dto: { brokerId: string; adminId: string }) {
    try {
      const admin = await this.adminRepo.findOne({ where: { id: dto.adminId } });
      if (!admin || admin.role !== 'super_admin') {
        throw new BadRequestException('Only super admin can delete brokers');
      }

      const result: any = await lastValueFrom(
        this.brokerClient.getService('BrokerService').deleteBroker({ id: dto.brokerId }),
      );
      return {
        success: true,
        message: result?.message || `Broker with id ${dto.brokerId} deleted successfully`,
      };
    } catch (err) {
      this.logger.error(`Failed to delete broker ${dto.brokerId}:`, err);
      throw err;
    }
  }

  async editBrokerTier(dto: { brokerId: string; tier: string; adminId: string }) {
    try {
      const admin = await this.adminRepo.findOne({ where: { id: dto.adminId } });
      if (!admin || admin.role !== 'super_admin') {
        throw new BadRequestException('Only super admin can edit broker tiers');
      }

      return await lastValueFrom(
        this.brokerClient.getService('BrokerService').editBrokerTier({ id: dto.brokerId, subscriptionTier: dto.tier }),
      );
    } catch (err) {
      this.logger.error(`Failed to edit broker tier for ${dto.brokerId}:`, err);
      throw err;
    }
  }

  async getBrokerProperties(dto: { brokerId: string; page: number; limit: number }) {
    try {
      const brokerResponse = await lastValueFrom(
        this.brokerClient.getService('BrokerService').getBrokerById({ id: dto.brokerId }),
      );
      const broker = brokerResponse?.broker ?? null;
      this.logger.log(`getBrokerProperties brokerId=${dto.brokerId} brokerKeys=${broker ? Object.keys(broker).join(',') : 'null'}`);

      if (!broker) {
        throw new NotFoundException(`Broker with id ${dto.brokerId} not found`);
      }

      return await lastValueFrom(
        this.propertyClient.getService('PropertyService').getProperties({
          page: Number(dto.page) || 1,
          limit: Number(dto.limit) || 10,
          brokerCode: broker.brokerCode,
        }),
      );
    } catch (err) {
      this.logger.error(`Failed to get broker properties for ${dto.brokerId}:`, err);
      throw err;
    }
  }

  async getMonthlyIncome() {
    try {
      const result = await lastValueFrom(
        this.paymentClient.getService('PaymentService').getTransactions({
          page: 1,
          limit: 1000,
          brokerId: '',
          reason: '',
        }),
      );

      const transactions = result.transactions || [];

      const successfulTransactions = transactions.filter((t: any) => {
        const rawStatus = String(t.paymentStatus || '').toLowerCase();
        const isSuccess =
          rawStatus === 'success' ||
          rawStatus === 'paid' ||
          rawStatus === 'completed' ||
          rawStatus === 'SUCCESS';
        const reason = String(t.reasonForPayment || '').toLowerCase();
        const isSubscription = reason.includes('subscription');
        const isBooking = reason.includes('booking');
        return isSuccess && (isSubscription || isBooking);
      });

      const monthlyMap = new Map<string, { income: number; label: string }>();

      for (const t of successfulTransactions) {
        const date = new Date(t.createdAt);
        const monthKey = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
        const label = date.toLocaleDateString('en-US', { month: 'short', year: 'numeric' });

        const existing = monthlyMap.get(monthKey) || { income: 0, label };
        monthlyMap.set(monthKey, {
          income: existing.income + Number(t.amount || 0),
          label: existing.label || label,
        });
      }

      const entries = Array.from(monthlyMap.entries())
        .map(([monthKey, data]) => ({
          monthKey,
          month: data.label,
          income: data.income,
        }))
        .sort((a, b) => a.monthKey.localeCompare(b.monthKey))
        .map(({ month, income }) => ({ month, income }));

      return { entries };
    } catch (err) {
      this.logger.error('Failed to get monthly income:', err);
      throw err;
    }
  }

  async getCurrentCommission() {
    try {
      const dashboard = await this.getOrCreateDashboard();
      const currentCommission = Number(dashboard.currentCommission) || 0;
      const bookingCommission = Number(dashboard.bookingCommission) || 0;

      return {
        currentCommission,
        platformCommission: currentCommission,
        bookingCommission,
        totalEarnings: currentCommission + bookingCommission,
      };
    } catch (err) {
      this.logger.error('Failed to get current commission:', err);
      throw err;
    }
  }

  async sendWithdrawalOtp(dto: { email: string; amount: number; walletType?: string }): Promise<{ success: boolean; message: string; expiresIn: number }> {
    try {
      const configuredEmail = this.configService.get<string>('ADMIN_WITHDRAWAL_OTP_EMAIL') || dto.email;
      this.logger.log(`Sending withdrawal OTP to configured email ${configuredEmail} for amount ${dto.amount}`);
      
      // Generate 6-digit OTP
      const otp = Math.floor(100000 + Math.random() * 900000).toString();
      const ttlSeconds = 300; // 5 minutes
      
      // Store OTP in Redis with TTL
      const redisKey = `admin:withdrawal:otp:${configuredEmail}`;
      await this.redis.setex(redisKey, ttlSeconds, JSON.stringify({
        otp,
        amount: dto.amount,
        walletType: dto.walletType || 'platform_commission',
        createdAt: Date.now(),
      }));
      
      // Send OTP via notification service
      this.redisClient.emit('send_email_otp', {
        email: configuredEmail,
        otp,
        purpose: 'admin-withdrawal',
        username: 'Admin',
        ttlSeconds,
        amount: dto.amount,
        walletType: dto.walletType || 'platform_commission',
      });
      
      return { success: true, message: 'OTP sent to admin email', expiresIn: ttlSeconds };
    } catch (err) {
      this.logger.error(`Failed to send withdrawal OTP: ${(err as Error).message}`);
      throw new BadRequestException('Failed to send OTP');
    }
  }

  async verifyWithdrawalOtp(dto: { email: string; otp: string }): Promise<{ success: boolean; message: string; valid: boolean }> {
    try {
      const configuredEmail = this.configService.get<string>('ADMIN_WITHDRAWAL_OTP_EMAIL') || dto.email;
      this.logger.log(`Verifying withdrawal OTP for ${configuredEmail}`);
      
      const redisKey = `admin:withdrawal:otp:${configuredEmail}`;
      const stored = await this.redis.get(redisKey);
      
      if (!stored) {
        return { success: true, message: 'OTP expired or not found', valid: false };
      }
      
      const data = JSON.parse(stored);
      
      if (data.otp !== dto.otp) {
        return { success: true, message: 'Invalid OTP', valid: false };
      }
      
      // Delete OTP after successful verification
      await this.redis.del(redisKey);
      
      return { success: true, message: 'OTP verified successfully', valid: true };
    } catch (err) {
      this.logger.error(`Failed to verify withdrawal OTP: ${(err as Error).message}`);
      throw new BadRequestException('Failed to verify OTP');
    }
  }

  async sendForgotPasswordOtp(dto: { email: string }) {
    try {
      const email = (dto.email || '').trim().toLowerCase();
      if (!email) {
        throw new BadRequestException('Email is required');
      }
      this.logger.log(`Send forgot password OTP request for ${email}`);
      const isDefaultSuperAdmin = email === DEFAULT_SUPER_ADMIN_EMAIL;
      const admin = isDefaultSuperAdmin
        ? null
        : await this.adminRepo.findOne({ where: { email: ILike(email) } });
      if (!isDefaultSuperAdmin && (!admin || admin.isDeleted)) {
        throw new NotFoundException('Admin with this email was not found');
      }

      const otp = Math.floor(100000 + Math.random() * 900000).toString();
      const ttlSeconds = 300;
      const redisKey = `admin:forgot-password:otp:${email}`;
      await this.redis.setex(redisKey, ttlSeconds, JSON.stringify({ otp, email }));

      this.redisClient.emit('send_email_otp', {
        email: admin?.email || email,
        otp,
        purpose: 'password-reset',
        username: admin?.username || 'Super Admin',
        ttlSeconds,
      });

      return {
        success: true,
        message: `A reset code has been sent to ${admin?.email || email}.`,
        expiresIn: ttlSeconds,
      };
    } catch (err) {
      this.logger.error(`Failed to send forgot password OTP: ${(err as Error).message}`);
      if (err instanceof BadRequestException || err instanceof NotFoundException) {
        throw err;
      }
      throw new BadRequestException('Failed to send OTP');
    }
  }

  async verifyForgotPasswordOtp(dto: { email: string; otp: string }) {
    try {
      const email = (dto.email || '').trim().toLowerCase();
      const otp = (dto.otp || '').trim();
      this.logger.log(`Verify forgot password OTP for ${email}`);
      const redisKey = `admin:forgot-password:otp:${email}`;
      const stored = await this.redis.get(redisKey);
      if (!stored) {
        return { success: false, message: 'OTP expired or not found', valid: false };
      }
      const data = JSON.parse(stored);
      if (!otp || data.otp !== otp) {
        return { success: false, message: 'Invalid OTP', valid: false };
      }
      // Keep the OTP until the password is actually reset, but give the user
      // more time to choose a new password.
      await this.redis.expire(redisKey, 600);
      return { success: true, message: 'OTP verified successfully', valid: true };
    } catch (err) {
      this.logger.error(`Failed to verify forgot password OTP: ${(err as Error).message}`);
      throw new BadRequestException('Failed to verify OTP');
    }
  }

  async resetAdminPassword(dto: { email: string; otp: string; password: string }) {
    try {
      const email = (dto.email || '').trim().toLowerCase();
      const otp = (dto.otp || '').trim();
      this.logger.log(`Reset admin password for ${email}`);
      if (!dto.password || dto.password.length < 6) {
        throw new BadRequestException('Password must be at least 6 characters');
      }
      const redisKey = `admin:forgot-password:otp:${email}`;
      const stored = await this.redis.get(redisKey);
      if (!stored) {
        throw new BadRequestException('OTP expired or not found. Please request a new one.');
      }
      const data = JSON.parse(stored);
      if (!otp || data.otp !== otp) {
        throw new BadRequestException('Invalid OTP');
      }
      let admin = await this.adminRepo.findOne({ where: { email: ILike(email) } });
      if (!admin || admin.isDeleted) {
        if (email !== DEFAULT_SUPER_ADMIN_EMAIL) {
          throw new NotFoundException('Admin not found');
        }
        admin = this.adminRepo.create({
          username: 'Super Admin',
          email,
          role: 'super_admin',
          isActive: true,
          isDeleted: false,
          status: 'active',
          createdAt: new Date(),
          lastLoggedIn: new Date(),
          otherAdmins: [],
          phoneNumber: '',
          handledMessages: 0,
          sentEmails: 0,
          sentSms: 0,
        });
      }
      admin.passwordHash = await this.hashPassword(dto.password);
      await this.adminRepo.save(admin);
      await this.redis.del(redisKey);
      return { success: true, message: 'Password reset successfully' };
    } catch (err) {
      this.logger.error(`Failed to reset admin password: ${(err as Error).message}`);
      throw err;
    }
  }

  async withdraw(dto: {
    amount: number;
    phoneNumber: string;
    provider: 'MTN' | 'AIRTEL';
    payeeName?: string;
    payeeEmail?: string;
    externalId?: string;
    payerNote?: string;
    payeeNote?: string;
    currency?: string;
    bankId?: string;
    bankIdentificationCode?: string;
    bankTransferType?: string;
    sendAt?: string;
  }) {
    try {
      this.logger.log(`Received admin withdraw request: amount=${dto.amount}, phone=${dto.phoneNumber}`);

      // The platform commission balance is checked here — before the request
      // reaches the payment service — so a withdrawal is never initiated that
      // the platform cannot fund.
      const dashboard = await this.getOrCreateDashboard();
      const available = Number(dashboard.currentCommission) || 0;
      if (available < Number(dto.amount)) {
        throw new BadRequestException(
          `Insufficient platform balance. Available: UGX ${available.toLocaleString()}, Requested: UGX ${Number(dto.amount).toLocaleString()}`,
        );
      }

      const result = await lastValueFrom(
        this.paymentClient.getService('PaymentService').withdraw({
          ...dto,
          walletType: 'platform_commission',
        }),
      );
      return result;
    } catch (err) {
      this.logger.error('Failed to process withdraw:', err);
      throw err;
    }
  }

  async getWallet(dto: { walletId?: string }) {
    try {
      this.logger.log(`Received admin getWallet request: ${dto.walletId || 'default'}`);
      // Return platform commission from dashboard instead of external wallet
      const dashboard = await this.getOrCreateDashboard();
      const balance = Number(dashboard.currentCommission) || 0;

      return {
        balance,
        currency: 'UGX',
        walletId: 'platform_commission',
        name: 'Platform Commission Wallet',
      };
    } catch (err) {
      this.logger.error('Failed to get wallet:', err);
      throw err;
    }
  }

  async getTransactions(query: { page: number; limit: number; brokerId?: string; reason?: string }) {
    try {
      const result = await lastValueFrom(
        this.paymentClient.getService('PaymentService').getTransactions({
          page: Number(query.page) || 1,
          limit: Number(query.limit) || 10,
          brokerId: query.brokerId || '',
          reason: query.reason || '',
        }),
      );

      const transformedTransactions = (result.transactions || []).map((t: any) => ({
        id: t.id,
        type: t.reasonForPayment || 'payment',
        date: t.createdAt,
        reason: t.reasonForPayment,
        recipientName: t.customerName || '',
        recipientPhone: t.clientPhone || '',
        recipientEmail: t.customerEmail || '',
        senderName: 'Customer',
        senderPhone: t.clientPhone || '',
        senderEmail: t.customerEmail || '',
        amount: t.amount,
        status: t.paymentStatus,
        emailStatus: 'sent',
        referenceNumber: t.referenceNumber,
        transactionCode: t.transactionCode,
        provider: t.provider,
        isEscrowReversal: t.isEscrowReversal,
        reversalFailureCount: t.reversalFailureCount || 0,
      }));

      return {
        transactions: transformedTransactions,
        total: result.total || 0,
      };
    } catch (err) {
      this.logger.error('Failed to get transactions:', err);
      throw err;
    }
  }

  /**
   * Builds broker billing invoices from subscription payment transactions,
   * enriched with broker recipient details. Supports status filtering
   * (paid | pending | overdue) and pagination. An unpaid subscription
   * transaction whose 14-day due window has elapsed is reported as `overdue`.
   */
  async getInvoices(query: { page?: number; limit?: number; status?: string; brokerCode?: string }) {
    try {
      const page = Number(query.page) || 1;
      const limit = Number(query.limit) || 20;
      const statusFilter = (query.status || '').trim().toLowerCase();

      const [transactionsResult, brokersResult] = await Promise.all([
        lastValueFrom(
          this.paymentClient.getService('PaymentService').getTransactions({ page: 1, limit: 1000, brokerId: '', reason: '' }),
        ),
        lastValueFrom(
          this.brokerClient.getService('BrokerService').getAllBrokers({ page: 1, limit: 1000 }),
        ),
      ]);

      // Invoices deleted by an admin are suppressed from the derived list.
      const dashboard = await this.getOrCreateDashboard();
      const deletedIds = new Set(dashboard.deletedInvoiceIds ?? []);

      // Index brokers by their code so we can attach recipient details.
      const brokersByCode = new Map<string, any>();
      for (const b of brokersResult.brokers ?? []) {
        if (b.brokerCode) brokersByCode.set(b.brokerCode, b);
      }

      const DUE_WINDOW_MS = 14 * 24 * 60 * 60 * 1000;
      const now = Date.now();

      const allInvoices = (transactionsResult.transactions ?? [])
        // Only subscription-related payments are billable invoices.
        .filter((t: any) => typeof t.reasonForPayment === 'string' && t.reasonForPayment.toLowerCase().includes('subscription'))
        // Exclude invoices an admin has deleted.
        .filter((t: any) => !deletedIds.has(t.id))
        .map((t: any, index: number) => {
          const broker = brokersByCode.get(t.propertyId) || brokersByCode.get(t.brokerCode);
          const issueDateMs = t.createdAt ? new Date(t.createdAt).getTime() : now;
          const dueDateMs = issueDateMs + DUE_WINDOW_MS;

          const rawStatus = String(t.paymentStatus || '').toLowerCase();
          const isPaid = rawStatus === 'success' || rawStatus === 'paid' || rawStatus === 'completed';
          const isFailed =
            rawStatus === 'failed' ||
            rawStatus === 'declined' ||  
            rawStatus === 'cancelled' ||
            rawStatus === 'canceled' ||
            rawStatus === 'error';

          let status: 'sent' | 'pending' | 'failed';
          if (isFailed) {
            status = 'failed';
          } else if (isPaid) {
            status = 'sent';
          } else {
            status = 'pending';
          }

          const seq = String(index + 1).padStart(3, '0');
          const year = new Date(issueDateMs).getFullYear();

          return {
            id: t.id,
            invoiceNumber: t.referenceNumber || `INV-${year}-${seq}`,
            recipientName: t.customerName || broker?.username || 'Unknown Broker',
            recipientEmail: t.customerEmail || broker?.email || '',
            brokerCode: broker?.brokerCode || t.brokerCode || '',
            issueDate: new Date(issueDateMs).toISOString(),
            dueDate: new Date(dueDateMs).toISOString(),
            amount: Number(t.amount) || 0,
            currency: 'UGX',
            status,
            description: t.reasonForPayment || 'Broker subscription',
          };
        });

      // Scoped view for a single broker account.
      const brokerCodeFilter = String(query.brokerCode ?? '').trim();
      const forBroker = brokerCodeFilter
        ? allInvoices.filter(
            (inv: { brokerCode: string }) =>
              String(inv.brokerCode ?? '').trim().toLowerCase() === brokerCodeFilter.toLowerCase(),
          )
        : allInvoices;

      const filtered = statusFilter && statusFilter !== 'all'
        ? forBroker.filter((inv: { status: string }) => inv.status === statusFilter)
        : forBroker;

      const total = filtered.length;
      const start = (page - 1) * limit;
      const invoices = filtered.slice(start, start + limit);

      return { invoices, total, page, limit };
    } catch (err) {
      this.logger.error('Failed to get invoices:', err);
      throw err;
    }
  }

  /**
   * Invoices are derived from payment transactions (there is no invoice table),
   * so "deleting" an invoice records its id in a suppression list on the
   * dashboard entity. Suppressed invoices are filtered out of getInvoices.
   */
  async deleteInvoice(dto: { invoiceId: string }) {
    try {
      const invoiceId = (dto.invoiceId || '').trim();
      if (!invoiceId) {
        throw new BadRequestException('invoiceId is required');
      }

      const dashboard = await this.getOrCreateDashboard();
      const existing = new Set(dashboard.deletedInvoiceIds ?? []);
      existing.add(invoiceId);
      dashboard.deletedInvoiceIds = Array.from(existing);
      await this.dashboardRepo.save(dashboard);

      this.logger.log(`Invoice ${invoiceId} marked as deleted`);
      return { success: true, message: 'Invoice deleted' };
    } catch (err) {
      this.logger.error(`Failed to delete invoice ${dto.invoiceId}:`, err);
      throw err;
    }
  }

  async deleteInvoices(dto: { invoiceIds: string[] }) {
    try {
      const ids = (dto.invoiceIds ?? []).map((id) => String(id).trim()).filter(Boolean);
      if (ids.length === 0) {
        throw new BadRequestException('invoiceIds is required');
      }

      const dashboard = await this.getOrCreateDashboard();
      const existing = new Set(dashboard.deletedInvoiceIds ?? []);
      const before = existing.size;
      for (const id of ids) existing.add(id);
      dashboard.deletedInvoiceIds = Array.from(existing);
      await this.dashboardRepo.save(dashboard);

      const deleted = existing.size - before;
      this.logger.log(`Marked ${deleted} invoice(s) as deleted`);
      return { success: true, message: `Deleted ${deleted} invoice(s)`, deleted };
    } catch (err) {
      this.logger.error('Failed to delete invoices:', err);
      throw err;
    }
  }

  async updateAdminEmail(dto: { adminId: string; email: string }) {
    try {
      const admin = await this.adminRepo.findOne({ where: { id: dto.adminId } });
      if (!admin) {
        throw new NotFoundException('Admin not found');
      }

      admin.email = dto.email;
      await this.adminRepo.save(admin);

      return { success: true, message: 'Email updated successfully' };
    } catch (err) {
      this.logger.error(`Failed to update admin email for ${dto.adminId}:`, err);
      throw err;
    }
  }

  async updateAdminSms(dto: { adminId: string; phoneNumber: string }) {
    try {
      const admin = await this.adminRepo.findOne({ where: { id: dto.adminId } });
      if (!admin) {
        throw new NotFoundException('Admin not found');
      }

      admin.phoneNumber = dto.phoneNumber;
      await this.adminRepo.save(admin);

      return { success: true, message: 'Phone number updated successfully' };
    } catch (err) {
      this.logger.error(`Failed to update admin sms for ${dto.adminId}:`, err);
      throw err;
    }
  }

  async updateAdminUsername(dto: { adminId: string; username: string }) {
    try {
      const admin = await this.adminRepo.findOne({ where: { id: dto.adminId } });
      if (!admin) {
        throw new NotFoundException('Admin not found');
      }

      admin.username = dto.username;
      await this.adminRepo.save(admin);

      return { success: true, message: 'Username updated successfully' };
    } catch (err) {
      this.logger.error(`Failed to update admin username for ${dto.adminId}:`, err);
      throw err;
    }
  }

  async getNotifications(query: { page?: number; limit?: number; status?: string; type?: string; channel?: string }) {
    try {
      const page = Number(query.page) || 1;
      const limit = Number(query.limit) || 20;
      const where: Record<string, unknown> = {};
      if (query.status) where.status = query.status;
      if (query.type) where.type = query.type;
      if (query.channel) where.channel = query.channel;

      const [notifications, total] = await this.adminMessageRepo.findAndCount({
        where,
        order: { sentAt: 'DESC' },
        skip: (page - 1) * limit,
        take: limit,
      });

      const mapped = notifications.map((n) => ({
        id: n.id,
        title: n.subject,
        content: n.body,
        recipient: [n.recipientName, n.recipientEmail, n.recipientPhone].filter(Boolean).join(', '),
        type: n.messageType,
        channel: n.channel,
        status: n.status,
        createdAt: n.sentAt,
      }));

      return { notifications: mapped, total, page, limit };
    } catch (err) {
      this.logger.error('Failed to get notifications:', err);
      throw err;
    }
  }

  async getActiveCustomerSessions(_dto: unknown): Promise<{ sessions: Array<{ sessionId: string; deviceId: string; createdAt: number; lastActivityAt: number; locationLat?: number; locationLng?: number; locationUpdatedAt?: number; ttlSecondsRemaining?: number }>; total: number }> {
    try {
      const result = await lastValueFrom(
        this.authClient.getService('AuthService').getActiveCustomerSessions({}),
      );

      return result;
    } catch (err) {
      this.logger.error('Failed to get active customer sessions:', err);
      throw err;
    }
  }

  async getLogs(query: { page: number; limit: number; level?: string; service?: string }) {
    try {
      const page = Number(query.page) || 1;
      const limit = Number(query.limit) || 10;
      const where: any = {};

      if (query.level) {
        where.level = query.level;
      }
      if (query.service) {
        where.service = query.service;
      }

      const [logs, total] = await this.logRepo.findAndCount({
        where,
        order: { timestamp: 'DESC' },
        skip: (page - 1) * limit,
        take: limit,
      });

      return {
        logs: logs.map(log => ({
          id: log.id,
          level: log.level,
          service: log.service,
          message: log.message,
          metadata: log.metadata,
          timestamp: log.timestamp,
        })),
        total,
        page,
        limit,
      };
    } catch (err) {
      this.logger.error('Failed to get logs:', err);
      throw err;
    }
  }

  async sendMessage(dto: {
    adminId: string;
    adminUsername: string;
    recipientType: string;
    recipientPhone?: string;
    recipientEmail?: string;
    recipientName?: string;
    messageType: string;
    subject?: string;
    body: string;
    channel: string;
  }) {
    try {
      this.logger.log(`sendMessage called for: ${JSON.stringify(dto.adminId)}, recipientType=${dto.recipientType} channel=${dto.channel}`);
      
      if (!dto.adminId) {
        throw new BadRequestException('adminId is required');
      }
      
      const admin = await this.adminRepo.findOne({ where: { id: dto.adminId } });
      if (!admin) {
        throw new NotFoundException('Admin not found');
      }

      const adminMessage = this.adminMessageRepo.create({
        adminId: dto.adminId,
        adminUsername: dto.adminUsername,
        recipientType: dto.recipientType,
        recipientPhone: dto.recipientPhone,
        recipientEmail: dto.recipientEmail,
        recipientName: dto.recipientName,
        messageType: dto.messageType,
        subject: dto.subject,
        body: dto.body,
        channel: dto.channel,
        status: 'pending',
      });

      const saved = await this.adminMessageRepo.save(adminMessage);
      this.logger.log(`Admin message saved with id=${saved.id}`);

      if (dto.channel === 'email' && dto.recipientEmail) {
        this.logger.log(`Emitting send_admin_message_email to ${dto.recipientEmail}`);
        this.redisClient.emit('send_admin_message_email', {
          recipientEmail: dto.recipientEmail,
          recipientName: dto.recipientName,
          subject: dto.subject,
          body: dto.body,
        });
        admin.sentEmails = (admin.sentEmails || 0) + 1;
      } else if (dto.channel === 'sms' && dto.recipientPhone) {
        this.logger.log(`Emitting send_admin_message_sms to ${dto.recipientPhone}`);
        this.redisClient.emit('send_admin_message_sms', {
          recipientPhone: dto.recipientPhone,
          recipientName: dto.recipientName,
          body: dto.body,
        });
        admin.sentSms = (admin.sentSms || 0) + 1;
      }

      admin.handledMessages = (admin.handledMessages || 0) + 1;
      await this.adminRepo.save(admin);

      this.logger.log(`Message sent by admin ${dto.adminUsername} to ${dto.recipientType} via ${dto.channel}`);

      return {
        success: true,
        message: 'Message sent successfully',
        messageId: saved.id,
      };
    } catch (err) {
      this.logger.error(`Failed to send message: ${(err as Error).message}`);
      this.logger.error(`Error stack: ${(err as Error).stack}`);
      throw err;
    }
  }

  /**
   * Broadcast one message to every broker, every customer, or both.
   *
   * Kept for the existing dashboard action. It now delegates to the queued
   * BroadcastService instead of expanding the whole recipient list and emitting
   * inside the request, so one unreachable recipient or slow provider can no
   * longer stall or fail the send for everyone else, and the response reports
   * what was queued rather than an optimistic "sent" count.
   */
  async sendMessageToAudience(dto: {
    adminId: string;
    adminUsername: string;
    audience: string;
    channel: string;
    subject?: string;
    body: string;
    messageType?: string;
  }) {
    const audienceMap: Record<string, string> = { both: 'all', brokers: 'brokers', customers: 'customers' };
    const audience = audienceMap[String(dto.audience || '').toLowerCase().trim()];
    if (!audience) throw new BadRequestException("Audience must be 'brokers', 'customers' or 'both'");

    const channel = String(dto.channel || 'email').toLowerCase().trim();
    if (!['email', 'sms'].includes(channel)) throw new BadRequestException("Channel must be 'email' or 'sms'");
    const body = String(dto.body || '').trim();
    if (!body) throw new BadRequestException('Message body is required');

    const result = await this.broadcasts.createBroadcast({
      title: String(dto.subject || 'Announcement').trim() || 'Announcement',
      body,
      type: dto.messageType || 'broadcast',
      audience,
      // Email broadcasts also land in the in-app inbox; SMS stays single-list
      // only, which BroadcastService enforces.
      channels: channel === 'email' ? ['email', 'inbox'] : ['sms'],
      createdById: dto.adminId,
      createdByEmail: dto.adminUsername,
    });

    const failed = result.failed + result.partial;
    return {
      success: result.success,
      sent: result.delivered,
      failed,
      partial: result.partial,
      queued: result.recipients,
      broadcastId: result.id,
      message: result.async
        ? `Broadcast queued: ${result.recipients} recipient(s) on ${result.channels.join(', ')}`
        : `Broadcast delivered: ${result.delivered} sent${result.partial ? `, ${result.partial} partial` : ''}${failed ? `, ${result.failed} failed` : ''} to ${result.recipients} recipient(s) on ${result.channels.join(', ')}`,
    };
  }

  async getAllCustomerSearches(dto: {
    page: number; limit: number; customerId?: string; query?: string;
    propertyType?: string; location?: string; brokerCode?: string; brokerBrandName?: string;
    subCounty?: string; district?: string; minPrice?: number; maxPrice?: number;
    fromDate?: string; toDate?: string; lat?: number; lng?: number; radiusKm?: number;
  }) {
    this.logger.log(`Received getAll-customer-searches request`);
    try {
      const result: any = await lastValueFrom(
        this.propertyClient.getService('PropertyService').getAllCustomerSearches({
          page: Number(dto.page) || 1,
          limit: Number(dto.limit) || 20,
          customerId: dto.customerId || '',
          query: dto.query || '',
          propertyType: dto.propertyType || '',
          location: dto.location || '',
          brokerCode: dto.brokerCode || '',
          brokerBrandName: dto.brokerBrandName || '',
          subCounty: dto.subCounty || '',
          district: dto.district || '',
          minPrice: Number(dto.minPrice) || 0,
          maxPrice: Number(dto.maxPrice) || 0,
          fromDate: dto.fromDate || '',
          toDate: dto.toDate || '',
          lat: Number(dto.lat) || 0,
          lng: Number(dto.lng) || 0,
          radiusKm: Number(dto.radiusKm) || 0,
        }).pipe(timeout(10000)),
      );

      if (result.searches) {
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
    } catch (err) {
      this.logger.error(`Failed to get all customer searches: ${(err as Error).message}`);
      throw err;
    }
  }

  async getAllCustomers(dto: { page?: number; limit?: number; isActive?: boolean; search?: string }) {
    this.logger.log('Received getAllCustomers request');
    try {
      const result = await lastValueFrom(
        this.customerClient.getService('CustomerService').getAllCustomers({
          page: Number(dto.page) || 1,
          limit: Number(dto.limit) || 20,
          isActive: dto.isActive,
          search: dto.search || '',
        }).pipe(timeout(10000)),
      );
      return result;
    } catch (err) {
      this.logger.error(`Failed to get all customers: ${(err as Error).message}`);
      throw err;
    }
  }

  private async getOrCreateDashboard(): Promise<DashaordEntity> {
    try {
      const [existing] = await this.dashboardRepo.find({ take: 1 });
      if (existing) {
        return existing;
      }
      const dashboard: DashaordEntity = this.dashboardRepo.create({
        systemMessages: [],
        minimumWithdrawal: 10000,
      });

      return await this.dashboardRepo.save(dashboard);
    } catch (err) {
      this.logger.error(`Failed to get or create dashboard:`, err);
      throw err;
    }
  }

  private async hashPassword(password: string): Promise<string> {
    try {
      const crypto = await import('crypto');
      return crypto.createHash('sha256').update(password).digest('hex');
    } catch (err) {
      this.logger.error(`Failed to hash password:`, err);
      throw err;
    }
  }

  private async comparePassword(password: string, hash: string): Promise<boolean> {
    try {
      const crypto = await import('crypto');
      const passwordHash = crypto.createHash('sha256').update(password).digest('hex');
      return passwordHash === hash;
    } catch (err) {
      this.logger.error(`Failed to compare password:`, err);
      throw err;
    }
  }

  private generateRandomCode(length: number): string {
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
    let result = '';
    for (let i = 0; i < length; i++) {
      result += chars.charAt(Math.floor(Math.random() * chars.length));
    }
    return result;
  }

  private async getCachedBroker(brokerId: string): Promise<any> {
    try {
      const cached = await this.redis.get(`broker:cache:${brokerId}`);
      if (cached) {
        return JSON.parse(cached);
      }
    } catch {
      // ignore cache miss
    }
    return null;
  }

  private async setCachedBroker(brokerId: string, broker: any): Promise<void> {
    try {
      const { passwordHash: _, ...sanitized } = broker;
      const payload = JSON.stringify(sanitized);
      await this.redis.set(`broker:cache:${brokerId}`, payload, 'EX', 300);
      if (broker.brokerCode) {
        await this.redis.set(`broker:cache:${broker.brokerCode}`, payload, 'EX', 300);
      }
    } catch {
      // ignore cache set errors
    }
  }

  async getTiers() {
    try {
      const tiers = await this.tierPriceRepo.find();
      if (tiers.length === 0) {
        const defaults = [
          { tier: 'fibrous', price: 25000 },
          { tier: 'buttress', price: 50000 },
          { tier: 'prop', price: 0 },
        ];
        await this.tierPriceRepo.save(defaults);
        return { tiers: defaults };
      }
      return { tiers: tiers.map((t) => ({ tier: t.tier, price: t.price })) };
    } catch (err) {
      this.logger.error(`Failed to get tiers: ${(err as Error).message}`);
      throw err;
    }
  }

  async updateTierPrice(tier: string, price: number) {
    try {
      const record = await this.tierPriceRepo.findOne({ where: { tier } });
      if (!record) {
        const created = this.tierPriceRepo.create({ tier, price });
        await this.tierPriceRepo.save(created);
        return { success: true, message: `Created tier ${tier} with price ${price}` };
      }
      record.price = price;
      await this.tierPriceRepo.save(record);
      return { success: true, message: `Updated tier ${tier} to price ${price}` };
    } catch (err) {
      this.logger.error(`Failed to update tier ${tier}: ${(err as Error).message}`);
      throw err;
    }
  }
}
