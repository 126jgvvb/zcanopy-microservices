import { Controller, Logger } from '@nestjs/common';
import { EventPattern, MessagePattern, Payload } from '@nestjs/microservices';
import { NotificationService } from './notification.service';
import type { OtpNotificationPayload } from './otp-payload.interface';
import type { PaymentNotificationPayload, BrokerApprovalPayload, BrokerCreatedPayload } from './notification.service';

@Controller()
export class OtpNotificationController {
  private readonly logger = new Logger(OtpNotificationController.name);

  constructor(private readonly notificationService: NotificationService) {}

  @EventPattern('send_email_otp')
  async handleEmailOtp(@Payload() payload: OtpNotificationPayload) {
    this.logger.log(`Received send_email_otp for ${payload.email}`);
    try {
      await this.notificationService.sendEmailOtp(payload);
    } catch (error) {
      this.logger.error(`Failed to send email OTP: ${(error as Error).message}`);
    }
  }

  @EventPattern('send_sms_otp')
  async handleSmsOtp(@Payload() payload: OtpNotificationPayload) {
    this.logger.log(`Received send_sms_otp for ${payload.phoneNumber}`);
    this.logger.log(`SMS payload: ${JSON.stringify(payload)}`);
    try {
      await this.notificationService.sendSmsOtp(payload);
    } catch (error) {
      this.logger.error(`Failed to send SMS OTP: ${(error as Error).message}`);
    }
  }

  @EventPattern('send_whatsapp_otp')
  async handleWhatsappOtp(@Payload() payload: OtpNotificationPayload) {
    this.logger.log(`Received send_whatsapp_otp for ${payload.phoneNumber}`);
    try {
      await this.notificationService.sendWhatsappOtp(payload);
    } catch (error) {
      this.logger.error(`Failed to send whatsapp OTP: ${(error as Error).message}`);
    }
  }

  @EventPattern('send_payment_email')
  async handlePaymentEmail(@Payload() payload: PaymentNotificationPayload) {
    this.logger.log(`Received send_payment_email for ${payload.email}`);
    try {
      await this.notificationService.sendPaymentEmail(payload);
    } catch (error) {
      this.logger.error(`Failed to send payment email: ${(error as Error).message}`);
    }
  }

  @EventPattern('send_payment_sms')
  async handlePaymentSms(@Payload() payload: PaymentNotificationPayload) {
    this.logger.log(`Received send_payment_sms for ${payload.phoneNumber}`);
    try {
      await this.notificationService.sendPaymentSms(payload);
    } catch (error) {
      this.logger.error(`Failed to send payment SMS: ${(error as Error).message}`);
    }
  }

  @EventPattern('send_admin_payment_email')
  async handleAdminPaymentEmail(@Payload() payload: PaymentNotificationPayload) {
    this.logger.log(`Received send_admin_payment_email for ${payload.email}`);
    try {
      await this.notificationService.sendPaymentEmail(payload);
    } catch (error) {
      this.logger.error(`Failed to send admin payment email: ${(error as Error).message}`);
    }
  }

  @EventPattern('send_admin_payment_sms')
  async handleAdminPaymentSms(@Payload() payload: PaymentNotificationPayload) {
    this.logger.log(`Received send_admin_payment_sms for ${payload.phoneNumber}`);
    try {
      await this.notificationService.sendPaymentSms(payload);
    } catch (error) {
      this.logger.error(`Failed to send admin payment SMS: ${(error as Error).message}`);
    }
  }

  @EventPattern('send_property_payment_email')
  async handlePropertyPaymentEmail(@Payload() payload: any) {
    this.logger.log(`Received send_property_payment_email for ${payload.email}`);
    try {
      await this.notificationService.sendPropertyPaymentEmail(payload);
    } catch (error) {
      this.logger.error(`Failed to send property payment email: ${(error as Error).message}`);
    }
  }

  @EventPattern('send_property_payment_sms')
  async handlePropertyPaymentSms(@Payload() payload: any) {
    this.logger.log(`Received send_property_payment_sms for ${payload.phoneNumber}`);
    try {
      await this.notificationService.sendPropertyPaymentSms(payload);
    } catch (error) {
      this.logger.error(`Failed to send property payment SMS: ${(error as Error).message}`);
    }
  }

  @EventPattern('send_admin_property_payment_email')
  async handleAdminPropertyPaymentEmail(@Payload() payload: any) {
    this.logger.log(`Received send_admin_property_payment_email for ${payload.email}`);
    try {
      await this.notificationService.sendPropertyPaymentEmail(payload);
    } catch (error) {
      this.logger.error(`Failed to send admin property payment email: ${(error as Error).message}`);
    }
  }

  @EventPattern('send_broker_property_payment_email')
  async handleBrokerPropertyPaymentEmail(@Payload() payload: any) {
    this.logger.log(`Received send_broker_property_payment_email for ${payload.email}`);
    try {
      await this.notificationService.sendPropertyPaymentEmail(payload);
    } catch (error) {
      this.logger.error(`Failed to send broker property payment email: ${(error as Error).message}`);
    }
  }

  @EventPattern('send_property_created_email')
  async handlePropertyCreatedEmail(@Payload() payload: any) {
    this.logger.log(`Received send_property_created_email for ${payload.email}`);
    try {
      await this.notificationService.sendPropertyCreatedEmail(payload);
    } catch (error) {
      this.logger.error(`Failed to send property created email: ${(error as Error).message}`);
    }
  }

  @EventPattern('send_property_created_sms')
  async handlePropertyCreatedSms(@Payload() payload: any) {
    this.logger.log(`Received send_property_created_sms for ${payload.phoneNumber}`);
    try {
      await this.notificationService.sendPropertyCreatedSms(payload);
    } catch (error) {
      this.logger.error(`Failed to send property created SMS: ${(error as Error).message}`);
    }
  }

  @EventPattern('send_property_updated_email')
  async handlePropertyUpdatedEmail(@Payload() payload: any) {
    this.logger.log(`Received send_property_updated_email for ${payload.email}`);
    try {
      await this.notificationService.sendPropertyUpdatedEmail(payload);
    } catch (error) {
      this.logger.error(`Failed to send property updated email: ${(error as Error).message}`);
    }
  }

  @EventPattern('send_property_updated_sms')
  async handlePropertyUpdatedSms(@Payload() payload: any) {
    this.logger.log(`Received send_property_updated_sms for ${payload.phoneNumber}`);
    try {
      await this.notificationService.sendPropertyUpdatedSms(payload);
    } catch (error) {
      this.logger.error(`Failed to send property updated SMS: ${(error as Error).message}`);
    }
  }

  @EventPattern('send_property_deleted_email')
  async handlePropertyDeletedEmail(@Payload() payload: any) {
    this.logger.log(`Received send_property_deleted_email for ${payload.email}`);
    try {
      await this.notificationService.sendPropertyDeletedEmail(payload);
    } catch (error) {
      this.logger.error(`Failed to send property deleted email: ${(error as Error).message}`);
    }
  }

  @EventPattern('send_property_deleted_sms')
  async handlePropertyDeletedSms(@Payload() payload: any) {
    this.logger.log(`Received send_property_deleted_sms for ${payload.phoneNumber}`);
    try {
      await this.notificationService.sendPropertyDeletedSms(payload);
    } catch (error) {
      this.logger.error(`Failed to send property deleted SMS: ${(error as Error).message}`);
    }
  }

  @EventPattern('send_admin_message_email')
  async handleAdminMessageEmail(@Payload() payload: any) {
    this.logger.log(`Received send_admin_message_email for ${payload.recipientEmail}`);
    try {
      await this.notificationService.sendAdminMessage({
        channel: 'email',
        recipientEmail: payload.recipientEmail,
        recipientName: payload.recipientName,
        subject: payload.subject,
        body: payload.body,
      });
    } catch (error) {
      this.logger.error(`Failed to send admin message email: ${(error as Error).message}`);
    }
  }

  @EventPattern('send_admin_message_sms')
  async handleAdminMessageSms(@Payload() payload: any) {
    this.logger.log(`Received send_admin_message_sms for ${payload.recipientPhone}`);
    try {
      await this.notificationService.sendAdminMessage({
        channel: 'sms',
        recipientPhone: payload.recipientPhone,
        recipientName: payload.recipientName,
        body: payload.body,
      });
    } catch (error) {
      this.logger.error(`Failed to send admin message SMS: ${(error as Error).message}`);
    }
  }

  @EventPattern('broker_code_created')
  async handleBrokerCodeCreated(@Payload() payload: { email: string; username: string; brokerCode: string }) {
    this.logger.log(`Received broker_code_created for ${payload.email}`);
    try {
      await this.notificationService.sendBrokerCodeCreated(payload);
    } catch (error) {
      this.logger.error(`Failed to send broker code created notification: ${(error as Error).message}`);
    }
  }

  @EventPattern('send_broker_approved_email')
  async handleBrokerApprovedEmail(@Payload() payload: BrokerApprovalPayload) {
    this.logger.log(`Received send_broker_approved_email for ${payload.email}`);
    try {
      await this.notificationService.sendBrokerApprovalEmail(payload);
    } catch (error) {
      this.logger.error(`Failed to send broker approval email: ${(error as Error).message}`);
    }
  }

  @EventPattern('send_broker_approved_sms')
  async handleBrokerApprovedSms(@Payload() payload: BrokerApprovalPayload) {
    this.logger.log(`Received send_broker_approved_sms for ${payload.phoneNumber}`);
    try {
      await this.notificationService.sendBrokerApprovalSms(payload);
    } catch (error) {
      this.logger.error(`Failed to send broker approval SMS: ${(error as Error).message}`);
    }
  }

  @EventPattern('broker_created')
  async handleBrokerCreated(@Payload() payload: BrokerCreatedPayload) {
    this.logger.log(`Received broker_created for ${payload.email}`);
    try {
      await this.notificationService.sendBrokerCreated(payload);
    } catch (error) {
      this.logger.error(`Failed to send broker created notification: ${(error as Error).message}`);
    }
  }

  @EventPattern('payment_failed')
  async handlePaymentFailed(@Payload() payload: any) {
    this.logger.log(`Received payment_failed for broker ${payload.brokerId}`);
    try {
      await this.notificationService.sendPaymentFailed(payload);
    } catch (error) {
      this.logger.error(`Failed to send payment failed notification: ${(error as Error).message}`);
    }
  }

  @EventPattern('broker_login_new_device')
  async handleBrokerLoginNewDevice(@Payload() payload: any) {
    this.logger.log(`Received broker_login_new_device for broker ${payload.brokerCode}`);
    try {
      await this.notificationService.sendBrokerLoginNewDevice(payload);
    } catch (error) {
      this.logger.error(`Failed to send broker new device login notification: ${(error as Error).message}`);
    }
  }

  @EventPattern('send_password_changed_email')
  async handlePasswordChangedEmail(@Payload() payload: any) {
    this.logger.log(`Received send_password_changed_email for ${payload.email}`);
    try {
      await this.notificationService.sendPasswordChanged(payload);
    } catch (error) {
      this.logger.error(`Failed to send password changed email: ${(error as Error).message}`);
    }
  }

  @EventPattern('send_account_deleted_email')
  async handleAccountDeletedEmail(@Payload() payload: any) {
    this.logger.log(`Received send_account_deleted_email for ${payload.email}`);
    try {
      await this.notificationService.sendAccountDeleted(payload);
    } catch (error) {
      this.logger.error(`Failed to send account deleted email: ${(error as Error).message}`);
    }
  }

  // ---------------------------------------------------------------------------
  // Request/response message patterns (used by the API gateway)
  // ---------------------------------------------------------------------------

  @MessagePattern('get_notifications')
  async getNotifications(@Payload() payload: any) {
    // Derive the owner from the caller's broker session; never trust a
    // client-supplied brokerCode/recipient for scoping.
    const brokerCode = await this.notificationService.resolveBrokerCodeFromSession(
      payload?.sessionToken,
      payload?.sessionId,
    );

    if (!brokerCode) {
      this.logger.warn('Rejected get_notifications: invalid or missing broker session');
      return { notifications: [], total: 0, page: 1, limit: 20, unreadCount: 0, error: 'UNAUTHORIZED' };
    }

    this.logger.log(`Received get_notifications request (brokerCode=${brokerCode})`);
    return this.notificationService.getNotifications({
      page: payload?.page,
      limit: payload?.limit,
      status: payload?.status,
      type: payload?.type,
      channel: payload?.channel,
      brokerCode,
      read: payload?.read,
    });
  }

  @MessagePattern('mark_as_read')
  async markAsRead(@Payload() payload: any) {
    const brokerCode = await this.notificationService.resolveBrokerCodeFromSession(
      payload?.sessionToken,
      payload?.sessionId,
    );

    if (!brokerCode) {
      this.logger.warn('Rejected mark_as_read: invalid or missing broker session');
      return { success: false, updated: 0, error: 'UNAUTHORIZED' };
    }

    this.logger.log(`Received mark_as_read request (brokerCode=${brokerCode}, id=${payload?.id ?? ''})`);
    return this.notificationService.markAsRead({
      id: payload?.id,
      ids: payload?.ids,
      brokerCode,
      all: payload?.all,
    });
  }

  @EventPattern('customer_booking_confirmation')
  async handleCustomerBookingConfirmation(@Payload() payload: any) {
    this.logger.log(`Received customer_booking_confirmation for ${payload.customerEmail} / ${payload.customerPhone}`);
    try {
      if (payload.customerEmail) {
        await this.notificationService.sendBookingConfirmationEmail({
          email: payload.customerEmail,
          username: payload.customerName,
          propertyTitle: payload.propertyTitle,
          location: payload.location,
          amount: payload.amount,
          transactionCode: payload.transactionCode,
          bookingCode: payload.bookingCode,
          date: payload.date,
          status: payload.status,
          brokerPhone: payload.brokerPhone,
        });
      }
      if (payload.customerPhone) {
        await this.notificationService.sendBookingConfirmationSms({
          phoneNumber: payload.customerPhone,
          username: payload.customerName,
          propertyTitle: payload.propertyTitle,
          amount: payload.amount,
          bookingCode: payload.bookingCode,
          date: payload.date,
          status: payload.status,
          brokerPhone: payload.brokerPhone,
        });
      }
    } catch (error) {
      this.logger.error(`Failed to handle customer booking confirmation: ${(error as Error).message}`);
    }
  }

  @EventPattern('save_broker_notification')
  async handleSaveBrokerNotification(@Payload() payload: any) {
    this.logger.log(`Received save_broker_notification for ${payload?.brokerCode}`);
    try {
      return await this.notificationService.saveBrokerNotification(payload);
    } catch (error) {
      this.logger.error(`Failed to store broker inbox row: ${(error as Error).message}`);
      return { success: false, message: (error as Error).message };
    }
  }
}
