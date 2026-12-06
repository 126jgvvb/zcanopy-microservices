import { Injectable, Logger, Inject, OnModuleInit, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ClientProxy } from '@nestjs/microservices';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import Redis from 'ioredis';
import * as admin from 'firebase-admin';
import { Resend } from 'resend';
import axios from 'axios';
import { OtpChannel, OtpNotificationPayload } from './otp-payload.interface';
import { NotificationEntity } from '../entitty/notification.entity';
import { SupportMessageEntity } from '../entitty/support-message.entity';
import {
  otpEmailHtml,
  passwordResetEmailHtml,
  passwordChangedEmailHtml,
  accountDeletedEmailHtml,
  adminAlertEmailHtml,
  brokerAccountCreatedEmailHtml,
  brokerApprovalEmailHtml,
  paymentConfirmationEmailHtml,
  propertyPaymentConfirmationEmailHtml,
  bookingConfirmationEmailHtml,
  bookingConfirmationSmsBody,
  brokerBookingDepositEmailHtml,
  brokerBookingDepositSmsBody,
  propertyCreatedEmailHtml,
  propertyUpdatedEmailHtml,
  propertyDeletedEmailHtml,
  adminWithdrawalOtpEmailHtml,
  demandOpportunityEmailHtml,
  type DemandOpportunityPayload,
} from './email-templates';

export interface PaymentNotificationPayload {
  email?: string;
  phoneNumber?: string;
  username?: string;
  invoice: {
    referenceNumber: string;
    transactionId: string;
    tier: string;
    amount: number;
    brokerName: string;
    brokerCode: string;
    date: string;
    proofCode: string;
  };
  purpose?: string;
}

export interface BrokerApprovalPayload {
  brokerId: string;
  username: string;
  email: string;
  phoneNumber: string;
  brokerCode: string;
}

export interface BrokerCreatedPayload {
  brokerId: string;
  username: string;
  email: string;
  phoneNumber?: string;
  brokerCode: string;
  createdAt?: string | Date;
}

export interface PaymentFailedPayload {
  brokerId: string;
  username: string;
  tier: string;
  message: string;
  timestamp: string;
}

export interface BrokerLoginNewDevicePayload {
  brokerId: string;
  brokerCode: string;
  email: string;
  username: string;
  oldDeviceId?: string;
  newDeviceId: string;
}

export interface PasswordChangedPayload {
  email: string;
  username?: string;
}

export interface AccountDeletedPayload {
  email: string;
  username?: string;
}

interface DispatchResult {
  success: boolean;
  messageId?: string;
  error?: string;
}

interface PropertyPaymentInvoice {
  customerPhone: string;
  customerEmail: string;
  customerName: string;
  amount: number;
  recipientPhone: string;
  recipientName: string;
  transactionCode: string;
  date: string;
}

@Injectable()
export class NotificationService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(NotificationService.name);
  private subscriber!: Redis;
  private redis!: Redis;

  private ugatextClientId: string;
  private ugatextClientSecret: string;
  private ugatextSenderId: string;

  private resendApiKey: string;
  private resendFromEmail: string;

  constructor(
    private readonly configService: ConfigService,
    @InjectRepository(NotificationEntity)
    private readonly notificationRepo: Repository<NotificationEntity>,
    @InjectRepository(SupportMessageEntity)
    private readonly supportMessageRepo: Repository<SupportMessageEntity>,
    @Inject('REDIS_CLIENT') private readonly redisClient: ClientProxy,
  ) {
    this.ugatextClientId = this.configService.get<string>('UGATEXT_CLIENT_ID') || '';
    this.ugatextClientSecret = this.configService.get<string>('UGATEXT_CLIENT_SECRET') || '';
    this.ugatextSenderId = this.configService.get<string>('UGATEXT_SENDER_ID') || 'UGATEXT';

    this.resendApiKey = this.configService.get<string>('RESEND_API_KEY') || '';
    this.resendFromEmail = this.configService.get<string>('RESEND_FROM_EMAIL') || 'ZCanopy <noreply@zcanopy.com>';
  }

  async onModuleInit() {
    const redisHost = this.configService.get<string>('REDIS_HOST') || 'localhost';
    const redisPort = Number(this.configService.get<string>('REDIS_PORT') || '6379');
    const redisPassword = this.configService.get<string>('REDIS_PASSWORD') || undefined;
    const redisDb = Number(this.configService.get<string>('REDIS_DB') || '0');

    this.subscriber = new Redis({
      host: redisHost,
      port: redisPort,
      password: redisPassword,
      db: redisDb,
      connectTimeout: 10000,
      retryStrategy: (times) => Math.min(times * 500, 5000),
      maxRetriesPerRequest: 10,
      reconnectOnFailedAttempt: true,
      keepAlive: 60,
    });
    this.subscriber.on('error', (err: Error) =>
      this.logger.error(`Subscriber Redis connection error: ${err.message}`),
    );

    this.redis = new Redis({
      host: redisHost,
      port: redisPort,
      password: redisPassword,
      db: redisDb,
      connectTimeout: 10000,
      retryStrategy: (times) => Math.min(times * 500, 5000),
      maxRetriesPerRequest: 10,
      reconnectOnFailedAttempt: true,
      keepAlive: 60,
    });
    this.redis.on('error', (err: Error) =>
      this.logger.error(`Redis client connection error: ${err.message}`),
    );

    this.subscriber.subscribe('get_notifications', (err) => {
      if (err) {
        console.error('Failed to subscribe to get_notifications', err);
      }
    });

    this.subscriber.subscribe('send_fcm_notification', (err) => {
      if (err) {
        console.error('Failed to subscribe to send_fcm_notification', err);
      }
    });

    this.subscriber.subscribe('send_broker_demand_email', (err) => {
      if (err) {
        console.error('Failed to subscribe to send_broker_demand_email', err);
      }
    });

    this.subscriber.subscribe('send_broker_fcm_notification', (err) => {
      if (err) {
        console.error('Failed to subscribe to send_broker_fcm_notification', err);
      }
    });

    this.subscriber.subscribe('send_broker_booking_created_email', (err) => {
      if (err) {
        console.error('Failed to subscribe to send_broker_booking_created_email', err);
      }
    });

    this.subscriber.subscribe('send_broker_booking_created_sms', (err) => {
      if (err) {
        console.error('Failed to subscribe to send_broker_booking_created_sms', err);
      }
    });

    this.subscriber.subscribe('send_property_payment_invoice', (err) => {
      if (err) {
        console.error('Failed to subscribe to send_property_payment_invoice', err);
      }
    });

    this.subscriber.subscribe('send_email_otp', (err) => {
      if (err) {
        console.error('Failed to subscribe to send_email_otp', err);
      }
    });

    this.subscriber.subscribe('send_admin_message_email', (err) => {
      if (err) {
        console.error('Failed to subscribe to send_admin_message_email', err);
      }
    });

    this.subscriber.on('message', async (channel, message) => {
      if (channel === 'get_notifications') {
        try {
          const raw = JSON.parse(message);
          const data = raw.data || raw;
          const result = await this.getNotifications({
            page: data.page,
            limit: data.limit,
            status: data.status,
            type: data.type,
            channel: data.channel,
            recipient: data.recipient,
            brokerCode: data.brokerCode,
            read: data.read,
          });

          this.redisClient.emit(data.responseChannel || 'notifications_report', {
            requestId: data.requestId,
            ...result,
          });

          this.logger.log(`Responded to notifications request ${data.requestId || ''}`);
        } catch (error) {
          this.logger.error(`Failed to handle get_notifications: ${(error as Error).message}`);
        }
      } else if (channel === 'send_broker_booking_created_email') {
        try {
          const raw = JSON.parse(message);
          const data = raw.data || raw;
          await this.sendBrokerBookingCreatedEmail(data as any);
        } catch (error) {
          this.logger.error(`Failed to handle send_broker_booking_created_email: ${(error as Error).message}`);
        }
      } else if (channel === 'send_broker_booking_created_sms') {
        try {
          const raw = JSON.parse(message);
          const data = raw.data || raw;
          await this.sendBrokerBookingCreatedSms(data as any);
        } catch (error) {
          this.logger.error(`Failed to handle send_broker_booking_created_sms: ${(error as Error).message}`);
        }
      } else if (channel === 'send_fcm_notification') {
        try {
          const raw = JSON.parse(message);
          const data = raw.data || raw;
          await this.sendCustomerPush(data);
        } catch (error) {
          this.logger.error(`Failed to handle send_fcm_notification: ${(error as Error).message}`);
        }
      } else if (channel === 'send_broker_demand_email') {
        try {
          const raw = JSON.parse(message);
          const data = raw.data || raw;
          await this.sendBrokerDemandEmail(data);
        } catch (error) {
          this.logger.error(`Failed to handle send_broker_demand_email: ${(error as Error).message}`);
        }
      } else if (channel === 'send_broker_fcm_notification') {
        try {
          const raw = JSON.parse(message);
          const data = raw.data || raw;
          await this.sendFcmNotification(data.brokerCode, data.title, data.body, data.data, data.tokens);
        } catch (error) {
          this.logger.error(`Failed to handle send_broker_fcm_notification: ${(error as Error).message}`);
        }
      } else if (channel === 'send_property_payment_invoice') {
        try {
          const raw = JSON.parse(message);
          const data = raw.data || raw;
          this.logger.log(`Sending property payment invoice for transactionCode=${data.transactionCode}`);
          
          const invoice = {
            customerPhone: data.customerPhone,
            customerEmail: data.customerEmail,
            customerName: data.customerName,
            amount: data.amount,
            recipientPhone: data.recipientPhone || data.customerPhone,
            recipientName: data.recipientName || data.customerName,
            transactionCode: data.transactionCode,
            date: data.date,
          };

          if (data.customerEmail) {
            await this.sendPropertyPaymentEmail({
              email: data.customerEmail,
              username: data.customerName,
              invoice,
            });
          }

          if (data.customerPhone) {
            await this.sendPropertyPaymentSms({
              phoneNumber: data.customerPhone,
              username: data.customerName,
              invoice,
            });
          }
        } catch (error) {
          this.logger.error(`Failed to handle send_property_payment_invoice: ${(error as Error).message}`);
        }
      } else if (channel === 'send_email_otp') {
        try {
          const raw = JSON.parse(message);
          const data = raw.data || raw;
          this.logger.log(`Sending email OTP to ${data.email} for purpose=${data.purpose}`);
          
          await this.sendEmailOtp({
            email: data.email,
            otp: data.otp,
            purpose: data.purpose,
            username: data.username,
            ttlSeconds: data.ttlSeconds,
            amount: data.amount,
            walletType: data.walletType,
          });
        } catch (error) {
          this.logger.error(`Failed to handle send_email_otp: ${(error as Error).message}`);
        }
      } else if (channel === 'send_admin_message_email') {
        try {
          const raw = JSON.parse(message);
          const data = raw.data || raw;
          this.logger.log(`Sending admin message email to ${data.recipientEmail} subject=${data.subject}`);
          
          await this.sendAdminMessage({
            channel: 'email',
            recipientEmail: data.recipientEmail,
            recipientName: data.recipientName,
            subject: data.subject,
            body: data.body,
          });
        } catch (error) {
          this.logger.error(`Failed to handle send_admin_message_email: ${(error as Error).message}`);
        }
      }
    });

    this.logger.log('Subscribed to get_notifications Redis channel');
  }

  async onModuleDestroy() {
    if (this.subscriber) {
      await this.subscriber.quit();
    }
    if (this.redis) {
      await this.redis.quit();
    }
  }

  /**
   * Resolves the authenticated broker's `brokerCode` from a broker session
   * token (or raw sessionId). The token encodes `sessionId:brokerCode:ts` in
   * base64 and the session record lives in Redis at `broker:session:{id}`.
   * Returns null when the session is missing/expired/invalid.
   */
  async resolveBrokerCodeFromSession(sessionToken?: string, sessionId?: string): Promise<string | null> {
    let sid = sessionId;
    try {
      if (!sid && sessionToken) {
        const decoded = Buffer.from(sessionToken, 'base64').toString('utf-8');
        const [decodedSessionId] = decoded.split(':');
        sid = decodedSessionId;
      }
    } catch {
      return null;
    }

    if (!sid) {
      return null;
    }

    try {
      const raw = await this.redis.get(`broker:session:${sid}`);
      if (!raw) {
        return null;
      }
      const data = JSON.parse(raw);
      return data.brokerCode || null;
    } catch {
      return null;
    }
  }

  async sendEmailOtp(payload: OtpNotificationPayload) {
    try {
      if (!payload.email) {
        throw new Error('Cannot send email OTP: "email" is missing from payload');
      }
      console.log(`[OTP] Email OTP for ${payload.email}: ${payload.otp}`);
      let subject = 'Your verification code';
      let body: string;
      
      if (payload.purpose === 'password-reset') {
        subject = 'Reset your ZCanopy password';
        body = passwordResetEmailHtml({ otp: payload.otp, username: payload.username, ttlSeconds: payload.ttlSeconds, email: payload.email });
      } else if (payload.purpose === 'admin-withdrawal') {
        subject = 'ZCanopy withdrawal verification';
        body = adminWithdrawalOtpEmailHtml({ otp: payload.otp, username: payload.username, ttlSeconds: payload.ttlSeconds, amount: (payload as any).amount, walletType: (payload as any).walletType, email: payload.email });
      } else {
        body = otpEmailHtml({ otp: payload.otp, username: payload.username, ttlSeconds: payload.ttlSeconds, purpose: payload.purpose, email: payload.email });
      }
      
      const result = await this.dispatchEmail(payload.email, subject, body);
      await this.saveNotification({ type: 'otp', channel: 'email', title: subject, content: body, recipient: payload.email, result });
      return this.result('email', payload.email);
    } catch (err) {
      this.logger.error(`Failed to send email OTP: ${(err as Error).message}`);
      console.log(`[OTP] Email OTP for ${payload.email}: ${payload.otp} (send failed)`);
      throw err;
    }
  }

  async sendSmsOtp(payload: OtpNotificationPayload) {
    try {
      if (!payload.phoneNumber) {
        throw new Error('Cannot send sms OTP: "phoneNumber" is missing from payload');
      }
      console.log(`[OTP] SMS OTP for ${payload.phoneNumber}: ${payload.otp}`);
      const body = this.buildMessage(payload, 'sms');
      const result = await this.dispatchSms(payload.phoneNumber, body);
      await this.saveNotification({ type: 'otp', channel: 'sms', title: 'OTP Code', content: body, recipient: payload.phoneNumber, result });
      return this.result('sms', payload.phoneNumber);
    } catch (err) {
      this.logger.error(`Failed to send SMS OTP: ${(err as Error).message}`);
      console.log(`[OTP] SMS OTP for ${payload.phoneNumber}: ${payload.otp} (send failed)`);
      throw err;
    }
  }

  async sendWhatsappOtp(payload: OtpNotificationPayload) {
    try {
      if (!payload.phoneNumber) {
        throw new Error('Cannot send whatsapp OTP: "phoneNumber" is missing from payload');
      }
      console.log(`[OTP] WhatsApp OTP for ${payload.phoneNumber}: ${payload.otp}`);
      const body = this.buildMessage(payload, 'whatsapp');
      const result = await this.dispatchWhatsapp(payload.phoneNumber, body);
      await this.saveNotification({ type: 'otp', channel: 'whatsapp', title: 'OTP Code', content: body, recipient: payload.phoneNumber, result });
      return this.result('whatsapp', payload.phoneNumber);
    } catch (err) {
      this.logger.error(`Failed to send WhatsApp OTP: ${(err as Error).message}`);
      console.log(`[OTP] WhatsApp OTP for ${payload.phoneNumber}: ${payload.otp} (send failed)`);
      throw err;
    }
  }

  async sendPaymentEmail(payload: PaymentNotificationPayload) {
    try {
      if (!payload.email) {
        throw new Error('Cannot send payment email: "email" is missing from payload');
      }
      const subject = `Payment Confirmation - ${payload.invoice.tier} Subscription`;
      const body = paymentConfirmationEmailHtml({ username: payload.username, email: payload.email, invoice: payload.invoice });
      const result = await this.dispatchEmail(payload.email, subject, body);
      await this.saveNotification({ type: 'payment', channel: 'email', title: subject, content: body, recipient: payload.email, result });
      return this.result('email', payload.email);
    } catch (err) {
      this.logger.error(`Failed to send payment email: ${(err as Error).message}`);
      throw err;
    }
  }

  async sendPaymentSms(payload: PaymentNotificationPayload) {
    try {
      if (!payload.phoneNumber) {
        throw new Error('Cannot send payment SMS: "phoneNumber" is missing from payload');
      }
      const body = this.buildPaymentMessage(payload);
      const result = await this.dispatchSms(payload.phoneNumber, body);
      await this.saveNotification({ type: 'payment', channel: 'sms', title: 'Payment Confirmation', content: body, recipient: payload.phoneNumber, result });
      return this.result('sms', payload.phoneNumber);
    } catch (err) {
      this.logger.error(`Failed to send payment SMS: ${(err as Error).message}`);
      throw err;
    }
  }

  async sendPropertyPaymentEmail(payload: {
    email: string;
    username?: string;
    invoice: PropertyPaymentInvoice;
    purpose?: string;
  }) {
    try {
      if (!payload.email) {
        throw new Error('Cannot send property payment email: "email" is missing from payload');
      }
      const subject = `Property Payment Confirmation`;
      const body = propertyPaymentConfirmationEmailHtml({ username: payload.username, email: payload.email, invoice: payload.invoice });
      const result = await this.dispatchEmail(payload.email, subject, body);
      await this.saveNotification({ type: 'payment', channel: 'email', title: subject, content: body, recipient: payload.email, result });
      return this.result('email', payload.email);
    } catch (err) {
      this.logger.error(`Failed to send property payment email: ${(err as Error).message}`);
      throw err;
    }
  }

  async sendPropertyPaymentSms(payload: {
    phoneNumber: string;
    username?: string;
    invoice: PropertyPaymentInvoice;
    purpose?: string;
  }) {
    try {
      if (!payload.phoneNumber) {
        throw new Error('Cannot send property payment SMS: "phoneNumber" is missing from payload');
      }
      const body = this.buildPropertyPaymentMessage(payload);
      const result = await this.dispatchSms(payload.phoneNumber, body);
      await this.saveNotification({ type: 'payment', channel: 'sms', title: 'Property Payment Confirmation', content: body, recipient: payload.phoneNumber, result });
      return this.result('sms', payload.phoneNumber);
    } catch (err) {
      this.logger.error(`Failed to send property payment SMS: ${(err as Error).message}`);
      throw err;
    }
  }

  async sendPropertyCreatedEmail(payload: { email: string; username?: string; title: string; location?: string; price?: number; brokerBookingFee?: number; imageUrl?: string | null; lat?: number | null; lng?: number | null; createdAt?: string }) {
    try {
      if (!payload.email) {
        throw new Error('Cannot send property created email: "email" is missing from payload');
      }
      const subject = 'Property uploaded successfully';
      const body = propertyCreatedEmailHtml({ username: payload.username, email: payload.email, title: payload.title, location: payload.location, price: payload.price, brokerBookingFee: payload.brokerBookingFee, imageUrl: payload.imageUrl, lat: payload.lat, lng: payload.lng, createdAt: payload.createdAt });
      const result = await this.dispatchEmail(payload.email, subject, body);
      await this.saveNotification({ type: 'property', channel: 'email', title: subject, content: body, recipient: payload.email, result });
      return this.result('email', payload.email);
    } catch (err) {
      this.logger.error(`Failed to send property created email: ${(err as Error).message}`);
      throw err;
    }
  }

  async sendPropertyCreatedSms(payload: { phoneNumber: string; username?: string; title: string; brokerCode?: string }) {
    try {
      if (!payload.phoneNumber) {
        throw new Error('Cannot send property created SMS: "phoneNumber" is missing from payload');
      }
      const body = this.buildPropertyMessage(payload, 'uploaded');
      const result = await this.dispatchSms(payload.phoneNumber, body);
      await this.saveNotification({ type: 'property', channel: 'sms', title: 'Property uploaded', content: body, recipient: payload.phoneNumber, result, brokerCode: payload.brokerCode });
      return this.result('sms', payload.phoneNumber);
    } catch (err) {
      this.logger.error(`Failed to send property created SMS: ${(err as Error).message}`);
      throw err;
    }
  }

  async sendBrokerBookingCreatedEmail(payload: {
    email: string;
    username?: string;
    propertyTitle: string;
    customerName: string;
    customerPhone?: string;
    amount: number;
    transactionCode: string;
    bookingCode?: string;
    date?: string;
    brokerCode?: string;
  }) {
    try {
      if (!payload.email) {
        throw new Error('Cannot send booking created email: "email" is missing from payload');
      }
      const subject = 'Booking deposit received';
      const body = brokerBookingDepositEmailHtml({
        username: payload.username,
        email: payload.email,
        propertyTitle: payload.propertyTitle,
        customerName: payload.customerName,
        customerPhone: payload.customerPhone,
        amount: payload.amount,
        transactionCode: payload.transactionCode,
        bookingCode: payload.bookingCode,
        date: payload.date || new Date().toISOString(),
      });
      const result = await this.dispatchEmail(payload.email, subject, body);
      await this.saveNotification({ type: 'booking', channel: 'email', title: subject, content: body, recipient: payload.email, result, brokerCode: payload.brokerCode });
      return this.result('email', payload.email);
    } catch (err) {
      this.logger.error(`Failed to send booking created email: ${(err as Error).message}`);
      throw err;
    }
  }

  async sendBrokerBookingCreatedSms(payload: {
    phoneNumber: string;
    username?: string;
    propertyTitle: string;
    customerName: string;
    amount: number;
    transactionCode: string;
    bookingCode?: string;
    brokerCode?: string;
  }) {
    try {
      if (!payload.phoneNumber) {
        throw new Error('Cannot send booking created SMS: "phoneNumber" is missing from payload');
      }
      const body = brokerBookingDepositSmsBody({
        username: payload.username,
        propertyTitle: payload.propertyTitle,
        customerName: payload.customerName,
        amount: payload.amount,
        transactionCode: payload.transactionCode,
        bookingCode: payload.bookingCode,
      });
      const result = await this.dispatchSms(payload.phoneNumber, body);
      await this.saveNotification({ type: 'booking', channel: 'sms', title: 'Booking deposit received', content: body, recipient: payload.phoneNumber, result, brokerCode: payload.brokerCode });
      return this.result('sms', payload.phoneNumber);
    } catch (err) {
      this.logger.error(`Failed to send booking created SMS: ${(err as Error).message}`);
      throw err;
    }
  }

  async sendPropertyUpdatedEmail(payload: { email: string; username?: string; title: string; location?: string; price?: number; brokerBookingFee?: number; imageUrl?: string | null; lat?: number | null; lng?: number | null; updatedAt?: string }) {
    try {
      if (!payload.email) {
        throw new Error('Cannot send property updated email: "email" is missing from payload');
      }
      const subject = 'Property updated';
      const body = propertyUpdatedEmailHtml({ username: payload.username, email: payload.email, title: payload.title, location: payload.location, price: payload.price, brokerBookingFee: payload.brokerBookingFee, imageUrl: payload.imageUrl, lat: payload.lat, lng: payload.lng, updatedAt: payload.updatedAt });
      const result = await this.dispatchEmail(payload.email, subject, body);
      await this.saveNotification({ type: 'property', channel: 'email', title: subject, content: body, recipient: payload.email, result });
      return this.result('email', payload.email);
    } catch (err) {
      this.logger.error(`Failed to send property updated email: ${(err as Error).message}`);
      throw err;
    }
  }

  async sendPropertyUpdatedSms(payload: { phoneNumber: string; username?: string; title: string; brokerCode?: string }) {
    try {
      if (!payload.phoneNumber) {
        throw new Error('Cannot send property updated SMS: "phoneNumber" is missing from payload');
      }
      const body = this.buildPropertyMessage(payload, 'updated');
      const result = await this.dispatchSms(payload.phoneNumber, body);
      await this.saveNotification({ type: 'property', channel: 'sms', title: 'Property updated', content: body, recipient: payload.phoneNumber, result, brokerCode: payload.brokerCode });
      return this.result('sms', payload.phoneNumber);
    } catch (err) {
      this.logger.error(`Failed to send property updated SMS: ${(err as Error).message}`);
      throw err;
    }
  }

  async sendPropertyDeletedEmail(payload: { email: string; username?: string; title: string; brokerCode?: string }) {
    try {
      if (!payload.email) {
        throw new Error('Cannot send property deleted email: "email" is missing from payload');
      }
      const subject = 'Property removed';
      const body = propertyDeletedEmailHtml({ username: payload.username, email: payload.email, title: payload.title });
      const result = await this.dispatchEmail(payload.email, subject, body);
      await this.saveNotification({ type: 'property', channel: 'email', title: subject, content: body, recipient: payload.email, result, brokerCode: payload.brokerCode });
      return this.result('email', payload.email);
    } catch (err) {
      this.logger.error(`Failed to send property deleted email: ${(err as Error).message}`);
      throw err;
    }
  }

  async sendPropertyDeletedSms(payload: { phoneNumber: string; username?: string; title: string; brokerCode?: string }) {
    try {
      if (!payload.phoneNumber) {
        throw new Error('Cannot send property deleted SMS: "phoneNumber" is missing from payload');
      }
      const body = this.buildPropertyMessage(payload, 'removed');
      const result = await this.dispatchSms(payload.phoneNumber, body);
      await this.saveNotification({ type: 'property', channel: 'sms', title: 'Property removed', content: body, recipient: payload.phoneNumber, result, brokerCode: payload.brokerCode });
      return this.result('sms', payload.phoneNumber);
    } catch (err) {
      this.logger.error(`Failed to send property deleted SMS: ${(err as Error).message}`);
      throw err;
    }
  }

  async sendBookingConfirmationEmail(payload: { email: string; username?: string; propertyTitle: string; location?: string; amount: number; transactionCode: string; bookingCode: string; date: string; status?: string; brokerPhone: string }) {
    try {
      if (!payload.email) {
        throw new Error('Cannot send booking confirmation email: "email" is missing from payload');
      }
      if (!payload.brokerPhone) {
        throw new Error('Cannot send booking confirmation email: "brokerPhone" is missing from payload');
      }
      const subject = 'Booking confirmation';
      const body = bookingConfirmationEmailHtml({ username: payload.username, email: payload.email, propertyTitle: payload.propertyTitle, location: payload.location, amount: payload.amount, transactionCode: payload.transactionCode, bookingCode: payload.bookingCode, date: payload.date, status: payload.status, brokerPhone: payload.brokerPhone });
      const result = await this.dispatchEmail(payload.email, subject, body);
      await this.saveNotification({ type: 'booking', channel: 'email', title: subject, content: body, recipient: payload.email, result });
      return this.result('email', payload.email);
    } catch (err) {
      this.logger.error(`Failed to send booking confirmation email: ${(err as Error).message}`);
      throw err;
    }
  }

  async sendBookingConfirmationSms(payload: { phoneNumber: string; username?: string; propertyTitle: string; amount: number; bookingCode: string; date: string; status?: string; brokerPhone: string }) {
    try {
      if (!payload.phoneNumber) {
        throw new Error('Cannot send booking confirmation SMS: "phoneNumber" is missing from payload');
      }
      if (!payload.brokerPhone) {
        throw new Error('Cannot send booking confirmation SMS: "brokerPhone" is missing from payload');
      }
      const body = bookingConfirmationSmsBody({ username: payload.username, propertyTitle: payload.propertyTitle, amount: payload.amount, bookingCode: payload.bookingCode, date: payload.date, status: payload.status, brokerPhone: payload.brokerPhone });
      const result = await this.dispatchSms(payload.phoneNumber, body);
      await this.saveNotification({ type: 'booking', channel: 'sms', title: 'Booking confirmation', content: body, recipient: payload.phoneNumber, result });
      return this.result('sms', payload.phoneNumber);
    } catch (err) {
      this.logger.error(`Failed to send booking confirmation SMS: ${(err as Error).message}`);
      throw err;
    }
  }

  async sendAdminMessage(payload: {
    channel: string;
    recipientPhone?: string;
    recipientEmail?: string;
    subject?: string;
    body: string;
    recipientName?: string;
  }) {
    try {
      if (payload.channel === 'email' && payload.recipientEmail) {
        const subject = payload.subject || 'Message from Admin';
        const html = adminAlertEmailHtml({ subject, message: payload.body, recipientName: payload.recipientName });
        const result = await this.dispatchEmail(payload.recipientEmail, subject, html);
        await this.saveNotification({
          type: 'admin_message',
          channel: 'email',
          title: subject,
          content: html,
          recipient: payload.recipientEmail,
          result,
        });
        return this.result('email', payload.recipientEmail);
      }

      if (payload.channel === 'sms' && payload.recipientPhone) {
        const result = await this.dispatchSms(payload.recipientPhone, payload.body);
        await this.saveNotification({
          type: 'admin_message',
          channel: 'sms',
          title: 'Admin Message',
          content: payload.body,
          recipient: payload.recipientPhone,
          result,
        });
        return this.result('sms', payload.recipientPhone);
      }

      throw new Error(`Invalid channel or missing recipient for ${payload.channel}`);
    } catch (err) {
      this.logger.error(`Failed to send admin message: ${(err as Error).message}`);
      throw err;
    }
  }

  async sendBrokerApprovalEmail(payload: BrokerApprovalPayload) {
    try {
      const subject = 'Broker Account Approved';
      const body = brokerApprovalEmailHtml({ username: payload.username, email: payload.email, brokerCode: payload.brokerCode });
      const result = await this.dispatchEmail(payload.email, subject, body);
      await this.saveNotification({ type: 'broker_approval', channel: 'email', title: subject, content: body, recipient: payload.email, result });
      return this.result('email', payload.email);
    } catch (err) {
      this.logger.error(`Failed to send broker approval email: ${(err as Error).message}`);
      throw err;
    }
  }

  async sendBrokerApprovalSms(payload: BrokerApprovalPayload) {
    try {
      const body = `Hi ${payload.username}, your broker account has been approved. Your broker code is ${payload.brokerCode}.`;
      const result = await this.dispatchSms(payload.phoneNumber, body);
      await this.saveNotification({ type: 'broker_approval', channel: 'sms', title: 'Broker Account Approved', content: body, recipient: payload.phoneNumber, result });
      return this.result('sms', payload.phoneNumber);
    } catch (err) {
      this.logger.error(`Failed to send broker approval SMS: ${(err as Error).message}`);
      throw err;
    }
  }

  async sendBrokerCreated(payload: BrokerCreatedPayload) {
    try {
      const subject = 'New Broker Signup';
      const body = adminAlertEmailHtml({ subject, message: `New broker ${payload.username} (${payload.email}) signed up and is awaiting approval.`, recipientName: 'Admin' });
      const result = await this.dispatchEmail('admin@zcanopy.com', subject, body);
      await this.saveNotification({ type: 'broker_created', channel: 'email', title: subject, content: body, recipient: 'admin@zcanopy.com', result });
      return { success: true };
    } catch (err) {
      this.logger.error(`Failed to send broker created notification: ${(err as Error).message}`);
      throw err;
    }
  }

  async sendBrokerCodeCreated(payload: { email: string; username: string; brokerCode: string }) {
    try {
      const subject = 'Your Broker Account Code';
      const body = brokerAccountCreatedEmailHtml({ username: payload.username, email: payload.email, brokerCode: payload.brokerCode });
      const result = await this.dispatchEmail(payload.email, subject, body);
      await this.saveNotification({ type: 'broker_code_created', channel: 'email', title: subject, content: body, recipient: payload.email, result });
      return { success: true };
    } catch (err) {
      this.logger.error(`Failed to send broker code created notification: ${(err as Error).message}`);
      throw err;
    }
  }

  async sendPaymentFailed(payload: PaymentFailedPayload) {
    try {
      const subject = `Payment Failed - ${payload.tier}`;
      const body = adminAlertEmailHtml({ subject, message: `Payment for ${payload.tier} tier failed for broker ${payload.username}: ${payload.message}`, recipientName: 'Admin' });
      const result = await this.dispatchEmail('admin@zcanopy.com', subject, body);
      await this.saveNotification({ type: 'payment_failed', channel: 'email', title: subject, content: body, recipient: 'admin@zcanopy.com', result });
      return { success: true };
    } catch (err) {
      this.logger.error(`Failed to send payment failed notification: ${(err as Error).message}`);
      throw err;
    }
  }

  async sendBrokerLoginNewDevice(payload: BrokerLoginNewDevicePayload) {
    try {
      const subject = 'New Device Login Detected';
      const body = adminAlertEmailHtml({ subject, message: `Hi ${payload.username}, a new device login was detected for your broker account (${payload.brokerCode}). If this was not you, please secure your account immediately.`, recipientName: payload.username });
      const result = await this.dispatchEmail(payload.email, subject, body);
      await this.saveNotification({ type: 'broker_new_device', channel: 'email', title: subject, content: body, recipient: payload.email, result });
      return { success: true };
    } catch (err) {
      this.logger.error(`Failed to send broker login new device notification: ${(err as Error).message}`);
      throw err;
    }
  }

  async sendPasswordChanged(payload: PasswordChangedPayload) {
    try {
      if (!payload.email) {
        throw new Error('Cannot send password changed email: "email" is missing from payload');
      }
      const subject = 'ZCanopy password updated';
      const body = passwordChangedEmailHtml({ username: payload.username, email: payload.email });
      const result = await this.dispatchEmail(payload.email, subject, body);
      await this.saveNotification({ type: 'password_changed', channel: 'email', title: subject, content: body, recipient: payload.email, result });
      return { success: true };
    } catch (err) {
      this.logger.error(`Failed to send password changed notification: ${(err as Error).message}`);
      throw err;
    }
  }

  async sendAccountDeleted(payload: AccountDeletedPayload) {
    try {
      if (!payload.email) {
        throw new Error('Cannot send account deleted email: "email" is missing from payload');
      }
      const subject = 'ZCanopy account deleted';
      const body = accountDeletedEmailHtml({ username: payload.username, email: payload.email });
      const result = await this.dispatchEmail(payload.email, subject, body);
      await this.saveNotification({ type: 'account_deleted', channel: 'email', title: subject, content: body, recipient: payload.email, result });
      return { success: true };
    } catch (err) {
      this.logger.error(`Failed to send account deleted notification: ${(err as Error).message}`);
      throw err;
    }
  }

  /**
   * Persists an in-app inbox row for a broker without sending on any other
   * channel. Used by admin broadcasts where the admin picked "in-app" only.
   */
  async saveBrokerNotification(payload: {
    brokerCode?: string;
    type?: string;
    title?: string;
    content?: string;
    channel?: string;
  }) {
    const brokerCode = String(payload.brokerCode || '').trim();
    const title = String(payload.title || '').trim();
    if (!brokerCode || !title) return { success: false, message: 'brokerCode and title are required' };

    await this.saveNotification({
      type: String(payload.type || 'announcement'),
      channel: 'inbox',
      title,
      content: String(payload.content || ''),
      recipient: brokerCode,
      // A stored inbox row has no provider receipt, so report success to keep the
      // dispatcher's channel accounting honest.
      result: { success: true, messageId: '' },
      brokerCode,
    });
    this.logger.log(`Broker inbox row stored for ${brokerCode}: ${title}`);
    return { success: true, message: 'inbox row stored' };
  }

  /**
   * Aggregate demand alert to a broker. Email only plus the existing FCM path —
   * deliberately no SMS, because these are low-urgency and SMS is billed.
   */
  async sendBrokerDemandEmail(payload: {
    brokerCode?: string;
    email?: string;
    username?: string;
    subject?: string;
    payload?: DemandOpportunityPayload;
  }) {
    const email = String(payload.email || '').trim();
    if (!email) {
      this.logger.warn('send_broker_demand_email skipped: no email');
      return { success: false, message: 'Missing email' };
    }

    const subject = payload.subject || 'New demand you could serve';

    let body: string;
    try {
      body = demandOpportunityEmailHtml({ username: payload.username, data: payload.payload });
    } catch (err) {
      // A malformed payload should be logged and dropped, not crash the handler
      // the email channel shares with every other notification.
      this.logger.error(`Demand opportunity template failed for broker ${payload.brokerCode}: ${(err as Error).message}`);
      return { success: false, error: (err as Error).message };
    }

    const result = await this.dispatchEmail(email, subject, body);
    await this.saveNotification({
      type: 'demand_opportunity',
      channel: 'email',
      title: subject,
      // A plain summary is stored rather than the HTML so the broker inbox can
      // render the row without markup.
      content: `Demand alert: ${payload.payload?.opportunity?.propertyType ?? 'properties'} in ${payload.payload?.opportunity?.area ?? 'your area'} (${payload.payload?.demand?.distinctSearchers ?? 0} seekers)`,
      recipient: email,
      result,
      brokerCode: payload.brokerCode,
    });
    this.logger.log(`Demand opportunity email to broker ${payload.brokerCode} -> ${result.success ? 'sent' : 'failed'}`);
    return result;
  }

  /**
   * FCM fan-out shared by the broker and customer paths.
   *
   * Changes from the original single-token loop:
   *  - `sendEachForMulticast` in batches of 500 instead of one HTTP round trip
   *    per token, so a broker with many devices (or a demand alert to hundreds)
   *    does not hold an event-loop slot for minutes
   *  - the property image rides along (Android notification image, iOS
   *    mutable-content) so the tray shows a thumbnail
   *  - real unread badge instead of a hardcoded 1
   *  - tokens FCM reports as Unregistered/Invalid are published back so the
   *    owning service deactivates them rather than being retried forever
   */
  private async ensureFirebaseApp(): Promise<void> {
    if (admin.apps.length > 0) return;
    const projectId = process.env.FIREBASE_PROJECT_ID;
    const clientEmail = process.env.FIREBASE_CLIENT_EMAIL;
    const privateKey = process.env.FIREBASE_PRIVATE_KEY?.replace(/\\n/g, '\n');
    if (!projectId || !clientEmail || !privateKey) {
      throw new Error('Firebase service account is not configured (FIREBASE_PROJECT_ID/CLIENT_EMAIL/PRIVATE_KEY)');
    }
    admin.initializeApp({ credential: admin.credential.cert({ projectId, clientEmail, privateKey }) });
  }

  private async dispatchPush(input: {
    tokens: string[];
    title: string;
    body: string;
    data?: Record<string, string>;
    imageUrl?: string;
    badge?: number;
    channelId?: string;
    clickAction?: string;
  }): Promise<{ sent: number; failed: number; invalid: string[]; errors: string[] }> {
    await this.ensureFirebaseApp();
    const tokens = [...new Set((input.tokens || []).filter((token) => token && token.trim().length > 0))];
    const summary = { sent: 0, failed: 0, invalid: [] as string[], errors: [] as string[] };
    if (!tokens.length) return summary;

    const data = Object.fromEntries(
      Object.entries(input.data || {}).map(([key, value]) => [key, String(value ?? '')]),
    );

    for (let index = 0; index < tokens.length; index += 500) {
      const chunk = tokens.slice(index, index + 500);
      const message: admin.messaging.MulticastMessage = {
        tokens: chunk,
        notification: { title: input.title, body: input.body, imageUrl: input.imageUrl || undefined },
        data,
        android: {
          priority: 'high',
          notification: {
            channelId: input.channelId || 'zcanopy_channel',
            priority: 'high',
            imageUrl: input.imageUrl || undefined,
            clickAction: input.clickAction || undefined,
          },
        },
        apns: {
          headers: { 'apns-mutable-content': '1' },
          payload: {
            aps: {
              sound: 'default',
              badge: Number(input.badge ?? 1),
              ...(input.imageUrl ? { 'mutable-content': 1 } : {}),
            },
          },
        },
      };

      const messaging = admin.messaging();
      let response: Awaited<ReturnType<typeof messaging.sendEachForMulticast>>;
      try {
        response = await messaging.sendEachForMulticast(message);
      } catch (err) {
        this.logger.error(`Multicast push failed for ${chunk.length} tokens: ${(err as Error).message}`);
        summary.failed += chunk.length;
        summary.errors.push((err as Error).message);
        continue;
      }

      summary.sent += response.successCount;
      response.responses.forEach((entry, i) => {
        if (entry.success) return;
        summary.failed += 1;
        const code = entry.error?.code || '';
        if (code.includes('UNREGISTERED') || code.includes('INVALID_ARGUMENT')) {
          summary.invalid.push(chunk[i]);
        }
        summary.errors.push(`${code}: ${entry.error?.message ?? 'unknown'}`);
      });
    }

    if (summary.invalid.length) {
      // Cleanup is best effort: a broken publisher must not turn pushes that
      // actually went out into a reported failure.
      try {
        this.redis.publish(
          'fcm_tokens_invalid',
          JSON.stringify({ tokens: summary.invalid, reason: 'fcm unregistered/invalid', timestamp: new Date().toISOString() }),
        );
      } catch (err) {
        this.logger.warn(`Could not publish stale-token cleanup: ${(err as Error).message}`);
      }
      this.logger.warn(`Deactivating ${summary.invalid.length} stale FCM token(s)`);
    }

    return summary;
  }

  async sendFcmNotification(brokerCode: string, title: string, body: string, data?: Record<string, string>, tokens?: string[]) {
    if (!brokerCode || !title || !body) {
      this.logger.warn('Missing required fields for FCM notification');
      return { success: false, message: 'Missing required fields' };
    }

    const validTokens = (tokens || []).filter((token) => token && token.trim().length > 0);
    if (!validTokens.length) {
      this.logger.warn(`No active FCM tokens found for broker ${brokerCode}`);
      await this.saveNotification({ type: 'fcm', channel: 'fcm', title, content: body, recipient: brokerCode, result: { success: false, error: 'No active FCM tokens' }, brokerCode });
      return { success: false, message: 'No active FCM tokens' };
    }

    try {
      const summary = await this.dispatchPush({ tokens: validTokens, title, body, data });
      await this.saveNotification({
        type: 'fcm',
        channel: 'fcm',
        title,
        content: body,
        recipient: brokerCode,
        result: { success: summary.sent > 0, messageId: String(summary.sent), error: summary.errors[0] || '' },
        brokerCode,
      });
      return { success: summary.sent > 0, message: `Sent to ${summary.sent}/${validTokens.length} devices` };
    } catch (error) {
      this.logger.error(`sendFcmNotification failed for broker ${brokerCode}: ${(error as Error).message}`);
      await this.saveNotification({ type: 'fcm', channel: 'fcm', title, content: body, recipient: brokerCode, result: { success: false, error: (error as Error).message }, brokerCode });
      return { success: false, message: (error as Error).message };
    }
  }

  /**
   * Customer push. Previously emitted by the customer service onto a channel
   * nothing subscribed to, so no customer notification ever reached a device.
   */
  async sendCustomerPush(payload: {
    tokens?: string[];
    title?: string;
    body?: string;
    data?: Record<string, string>;
    imageUrl?: string;
    badge?: number;
    customerId?: string;
    deviceId?: string;
  }) {
    const title = String(payload.title || '').trim();
    const body = String(payload.body || '').trim();
    const tokens = (payload.tokens || []).map((token) => String(token || '').trim()).filter(Boolean);

    if (!title || !body || !tokens.length) {
      this.logger.warn('send_customer_push skipped: missing title, body or tokens');
      return { success: false, message: 'Missing title, body or tokens' };
    }

    const recipient = payload.customerId || payload.deviceId || 'customer';
    try {
      const summary = await this.dispatchPush({
        tokens,
        title,
        body,
        data: payload.data,
        imageUrl: payload.imageUrl,
        badge: payload.badge,
        clickAction: payload.data?.deepLink ? undefined : 'FLUTTER_NOTIFICATION_CLICK',
      });

      await this.saveNotification({
        type: String(payload.data?.type || 'property_match'),
        channel: 'fcm',
        title,
        content: body,
        recipient,
        result: { success: summary.sent > 0, messageId: String(summary.sent), error: summary.errors[0] || '' },
      });

      this.logger.log(`Customer push to ${recipient}: sent=${summary.sent} failed=${summary.failed}`);
      return { success: summary.sent > 0, message: `Sent to ${summary.sent}/${tokens.length} devices` };
    } catch (error) {
      this.logger.error(`sendCustomerPush failed for ${recipient}: ${(error as Error).message}`);
      await this.saveNotification({
        type: 'fcm',
        channel: 'fcm',
        title,
        content: body,
        recipient,
        result: { success: false, error: (error as Error).message },
      });
      return { success: false, message: (error as Error).message };
    }
  }

  async getNotifications(query: {
    page?: number;
    limit?: number;
    status?: string;
    type?: string;
    channel?: string;
    recipient?: string;
    brokerCode?: string;
    read?: boolean;
  }) {
    try {
      const page = Number(query.page) || 1;
      const limit = Number(query.limit) || 20;

      const where: Record<string, unknown> = {};
      if (query.status) where.status = query.status;
      if (query.type) where.type = query.type;
      if (query.channel) where.channel = query.channel;
      if (query.recipient) where.recipient = query.recipient;
      if (query.brokerCode) where.brokerCode = query.brokerCode;
      if (typeof query.read === 'boolean') where.read = query.read;

      const [notifications, total] = await this.notificationRepo.findAndCount({
        where,
        order: { createdAt: 'DESC' },
        skip: (page - 1) * limit,
        take: limit,
      });

      const unreadCount = await this.notificationRepo.count({
        where: { ...where, read: false },
      });

      return { notifications, total, page, limit, unreadCount };
    } catch (err) {
      this.logger.error(`Failed to get notifications: ${(err as Error).message}`);
      throw err;
    }
  }

  async getSupportMessages(query: { page?: number; limit?: number; status?: string; customerEmail?: string }) {
    try {
      const page = Number(query.page) || 1;
      const limit = Number(query.limit) || 20;

      const where: Record<string, unknown> = {};
      if (query.status) where.status = query.status;
      if (query.customerEmail) where.customerEmail = query.customerEmail;

      const [messages, total] = await this.supportMessageRepo.findAndCount({
        where,
        order: { receivedAt: 'DESC' },
        skip: (page - 1) * limit,
        take: limit,
      });

      return { messages, total, page, limit };
    } catch (err) {
      this.logger.error(`Failed to get support messages: ${(err as Error).message}`);
      throw err;
    }
  }

  async recordSupportMessage(data: {
    customerEmail: string;
    subject?: string;
    textContent?: string;
    htmlContent?: string;
    recipientInbox: string;
    resendEmailId?: string;
  }) {
    try {
      const message = this.supportMessageRepo.create({
        customerEmail: data.customerEmail,
        subject: data.subject,
        textContent: data.textContent,
        htmlContent: data.htmlContent,
        recipientInbox: data.recipientInbox,
        status: 'new',
      });

      const saved = await this.supportMessageRepo.save(message);
      this.logger.log(`Recorded support message id=${saved.id} from ${data.customerEmail}`);

      if (saved.id) {
        await this.attachSupportMessageBody(saved.id, data.resendEmailId);
      }

      const updated = await this.supportMessageRepo.findOne({ where: { id: saved.id } });

      this.redisClient.emit('support_message_received', {
        id: updated.id,
        customerEmail: updated.customerEmail,
        subject: updated.subject,
        textContent: updated.textContent,
        htmlContent: updated.htmlContent,
        recipientInbox: updated.recipientInbox,
        receivedAt: updated.receivedAt,
      });

      return saved;
    } catch (err) {
      this.logger.error(`Failed to record support message: ${(err as Error).message}`);
      throw err;
    }
  }

  /**
   * Resend's `email.received` webhook deliberately carries only metadata - the
   * body is not included and must be fetched from the received-emails API. Without
   * this the row (and every mirrored copy) is permanently missing its content.
   */
  async attachSupportMessageBody(id: number, resendEmailId?: string): Promise<void> {
    if (!resendEmailId) {
      this.logger.warn(`attachSupportMessageBody: no resendEmailId for support message ${id}`);
      return;
    }
    if (!this.resendApiKey) {
      this.logger.warn(`attachSupportMessageBody: RESEND_API_KEY missing for support message ${id}`);
      return;
    }

    try {
      const resend = new Resend(this.resendApiKey);
      const { data, error } = await resend.emails.receiving.get(resendEmailId);

      if (error || !data) {
        this.logger.warn(`attachSupportMessageBody: Resend returned no body for ${resendEmailId}: ${JSON.stringify(error)}`);
        return;
      }

      const html = data.html ?? undefined;
      // `text` is null for HTML-only emails, so derive a plain-text fallback.
      const text = data.text ?? (html ? this.stripHtml(html) : undefined);

      await this.supportMessageRepo.update(id, { textContent: text, htmlContent: html });
      this.logger.log(`attachSupportMessageBody: attached body to support message ${id} (text=${!!text} html=${!!html})`);
    } catch (err) {
      // Never fail the webhook because body retrieval failed; metadata is saved.
      this.logger.error(`attachSupportMessageBody failed for support message ${id}: ${(err as Error).message}`);
    }
  }

  /**
   * Mark one or more notifications as read, always scoped to a single owner
   * (`recipient` or `brokerCode`). A single `id`, a list of `ids`, or `all` of
   * the owner's notifications can be targeted. An owner is required so callers
   * can never mutate notifications they do not own.
   */
  async markAsRead(query: {
    id?: number;
    ids?: number[];
    recipient?: string;
    brokerCode?: string;
    all?: boolean;
  }) {
    try {
      // Ownership is mandatory: without a recipient/brokerCode we refuse to
      // mutate anything (prevents cross-account and system-wide updates).
      if (!query.recipient && !query.brokerCode) {
        return { success: false, updated: 0, message: 'An owner (recipient or brokerCode) is required' };
      }

      const ownerWhere: Record<string, unknown> = {};
      if (query.recipient) ownerWhere.recipient = query.recipient;
      if (query.brokerCode) ownerWhere.brokerCode = query.brokerCode;

      const rawIds: Array<number | undefined> = [];
      if (query.id !== undefined && query.id !== null) rawIds.push(Number(query.id));
      if (Array.isArray(query.ids)) rawIds.push(...query.ids.map((i) => Number(i)));
      const ids = rawIds.filter((i): i is number => typeof i === 'number' && Number.isInteger(i));

      if (ids.length > 0) {
        // Scope the id-based update to the owner so a caller can only mark their
        // own notifications, even if they guess another owner's ids.
        const result = await this.notificationRepo
          .createQueryBuilder()
          .update(NotificationEntity)
          .set({ read: true })
          .whereInIds(ids)
          .andWhere(
            query.brokerCode ? 'brokerCode = :brokerCode' : 'recipient = :recipient',
            query.brokerCode ? { brokerCode: query.brokerCode } : { recipient: query.recipient },
          )
          .execute();
        const updated = result.affected || 0;
        this.logger.log(`Marked ${updated} notification(s) as read by id (scoped to owner)`);
        return { success: true, updated };
      }

      if (!query.all) {
        return { success: false, updated: 0, message: 'Provide an id/ids to mark, or set all=true' };
      }

      // Bulk mark all of this owner's unread notifications.
      const result = await this.notificationRepo.update({ ...ownerWhere, read: false }, { read: true });
      const updated = result.affected || 0;
      this.logger.log(`Marked ${updated} notification(s) as read (bulk, scoped to owner)`);
      return { success: true, updated };
    } catch (err) {
      this.logger.error(`Failed to mark notifications as read: ${(err as Error).message}`);
      throw err;
    }
  }

  /**
   * Applies a UgaText delivery receipt to the notification row that was created
   * when the SMS was dispatched. Returns how many rows were updated.
   */
  async updateSmsStatusByProviderMessageId(
    messageId: string,
    status: 'sent' | 'delivered' | 'failed',
    error?: string,
  ): Promise<{ updated: number }> {
    if (!messageId) {
      return { updated: 0 };
    }

    try {
      const patch: Partial<NotificationEntity> = { status };
      if (error) {
        patch.error = error;
      }

      const result = await this.notificationRepo.update(
        { providerMessageId: messageId, channel: 'sms' },
        patch,
      );
      const updated = result.affected || 0;
      this.logger.log(
        `UgaText receipt messageId=${messageId} status=${status} updated=${updated}${error ? ` error=${error}` : ''}`,
      );
      return { updated };
    } catch (err) {
      this.logger.error(
        `Failed to update SMS status for messageId=${messageId}: ${(err as Error).message}`,
      );
      throw err;
    }
  }

  // ---------------------------------------------------------------------------
  // Transport implementations (UgaText SMS + Resend Email)
  // ---------------------------------------------------------------------------
  private async dispatchEmail(to: string, subject: string, body: string): Promise<DispatchResult> {
    if (!this.resendApiKey) {
      this.logger.warn('Resend API key not configured, skipping email dispatch');
      return { success: false, error: 'Resend API key not configured' };
    }

    try {
      const resend = new Resend(this.resendApiKey);
      const { data, error } = await resend.emails.send({
        from: this.resendFromEmail,
        to,
        subject,
        html: body,
        text: this.stripHtml(body),
      });

      if (error) {
        this.logger.error(`Failed to send email to ${to}: ${error.message}`);
        return { success: false, error: error.message };
      }

      const messageId = data?.id;
      if (messageId) {
        this.logger.log(`Email sent successfully to ${to}`);
        return { success: true, messageId };
      }

      const errorMessage = `Email dispatch unexpected response for ${to}: ${JSON.stringify(data)}`;
      this.logger.warn(errorMessage);
      return { success: false, error: errorMessage };
    } catch (error) {
      const errorMessage = (error as Error).message;
      this.logger.error(`Failed to send email to ${to}: ${errorMessage}`);
      return { success: false, error: errorMessage };
    }
  }

  private async dispatchSms(to: string, body: string): Promise<DispatchResult> {
    if (!this.ugatextClientId || !this.ugatextClientSecret) {
      this.logger.warn('UgaText credentials not configured, skipping SMS dispatch');
      return { success: false, error: 'UgaText credentials not configured' };
    }

    try {
      const response = await axios.post(
        'https://ugatext.com/api/v1/sms/send',
        {
          to: this.normalizePhoneNumber(to),
          sender_id: this.ugatextSenderId,
          message: body,
        },
        {
          headers: {
            'Client-ID': this.ugatextClientId,
            'Client-Secret': this.ugatextClientSecret,
            'Content-Type': 'application/json',
          },
          timeout: 15000,
        }
      );

      const messageId = response.data?.message_id;
      if (response.data?.success && messageId) {
        this.logger.log(`SMS sent successfully to ${to}`);
        return { success: true, messageId: String(messageId) };
      }

      const error = `SMS dispatch unexpected response for ${to}: ${JSON.stringify(response.data)}`;
      this.logger.warn(error);
      return { success: false, error };
    } catch (error) {
      const errorMessage = (error as any).response?.data?.error?.message || (error as Error).message;
      this.logger.error(`Failed to send SMS to ${to}: ${errorMessage}`);
      return { success: false, error: errorMessage };
    }
  }

  private async dispatchWhatsapp(to: string, body: string): Promise<DispatchResult> {
    this.logger.log(`[WHATSAPP] to=${to} body="${body}"`);
    return { success: true };
  }

  // ---------------------------------------------------------------------------
  // Persistence
  // ---------------------------------------------------------------------------

  private async saveNotification(opts: {
    type: string;
    channel: string;
    title: string;
    content: string;
    recipient: string;
    result: DispatchResult;
    brokerCode?: string;
  }) {
    try {
      const notification = this.notificationRepo.create({
        type: opts.type,
        channel: opts.channel,
        title: opts.title,
        content: opts.content,
        recipient: opts.recipient,
        status: opts.result.success ? 'sent' : 'failed',
        providerMessageId: opts.result.messageId,
        error: opts.result.error,
        brokerCode: opts.brokerCode,
        read: false,
      });
      const saved = await this.notificationRepo.save(notification);
      this.logger.log(`Saved notification id=${saved.id} type=${opts.type} channel=${opts.channel} status=${saved.status} recipient=${opts.recipient}`);
    } catch (err) {
      this.logger.error(`Failed to save notification: ${(err as Error).message}`);
    }
  }

  // ---------------------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------------------

  private buildMessage(payload: OtpNotificationPayload, _channel: OtpChannel): string {
    const greeting = payload.username ? `Hi ${payload.username}, ` : '';
    const expiry = payload.ttlSeconds
      ? ` It expires in ${Math.round(payload.ttlSeconds / 60)} minute(s).`
      : '';
    const purpose = payload.purpose ? ` for ${payload.purpose}` : '';
    return `${greeting}your verification code${purpose} is ${payload.otp}.${expiry}`;
  }

  private buildPaymentMessage(payload: PaymentNotificationPayload): string {
    const greeting = payload.username ? `Hi ${payload.username}, ` : '';
    const { referenceNumber, transactionId, tier, amount, brokerCode, date, proofCode } = payload.invoice;
    return `${greeting}Your payment for ${tier} subscription (UGX ${amount}) was successful. Ref: ${referenceNumber}, Txn: ${transactionId}, Broker Code: ${brokerCode}, Date: ${date}. Your proof code: ${proofCode}`;
  }

  private buildPropertyPaymentMessage(payload: {
    username?: string;
    invoice: PropertyPaymentInvoice;
  }): string {
    const greeting = payload.username ? `Hi ${payload.username}, ` : '';
    const { customerPhone, customerName, amount, recipientPhone, recipientName, transactionCode, date } = payload.invoice;
    return `${greeting}Your property payment of UGX ${amount} was successful. Customer: ${customerName} (${customerPhone}), Recipient: ${recipientName} (${recipientPhone}), Code: ${transactionCode}, Date: ${date}`;
  }

  private buildPropertyMessage(payload: { username?: string; title: string }, action: 'uploaded' | 'updated' | 'removed'): string {
    const greeting = payload.username ? `Hi ${payload.username}, ` : '';
    return `${greeting}Your property "${payload.title}" has been ${action}.`;
  }

  private result(channel: OtpChannel, destination: string) {
    return { success: true, channel, destination };
  }

  private stripHtml(html: string): string {
    return html.replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
  }

  private normalizePhoneNumber(phone: string): string {
    const digits = phone.replace(/[^\d]/g, '');
    if (!digits) {
      return phone;
    }
    if (phone.trim().startsWith('+')) {
      return `+${digits}`;
    }
    if (digits.startsWith('256')) {
      return `+${digits}`;
    }
    if (digits.startsWith('0') && digits.length === 10) {
      return `+256${digits.slice(1)}`;
    }
    return `+${digits}`;
  }

  async fetchEmailBody(resendEmailId: string)  : Promise<{ textContent?: string; htmlContent?: string }> {
    if (!resendEmailId) {
      return {};
    }
    if (!this.resendApiKey) {
      this.logger.warn(`fetchEmailBody: RESEND_API_KEY missing for ${resendEmailId}`);
      return {};
    }

    try {
      const resend = new Resend(this.resendApiKey);
      const { data, error } = await resend.emails.receiving.get(resendEmailId);

      if (error || !data) {
        this.logger.warn(`fetchEmailBody: Resend returned no body for ${resendEmailId}: ${JSON.stringify(error)}`);
        return {};
      }

      const htmlContent = data.html ?? undefined;
      const textContent = data.text ?? (htmlContent ? this.stripHtml(htmlContent) : undefined);

      return { textContent, htmlContent };
    } catch (err) {
      this.logger.warn(`fetchEmailBody failed for ${resendEmailId}: ${(err as Error).message}`);
      return {};
    }
  }
}
