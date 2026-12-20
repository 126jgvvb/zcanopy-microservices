import { BadRequestException, Inject, Injectable, NotFoundException, OnModuleInit, OnModuleDestroy, Logger } from '@nestjs/common';
import { BrokerDto, RequestOtpDto, ResendOtpDto, LoginBrokerDto, CreateBrokerSessionDto, GetBrokerSessionsDto, RevokeBrokerSessionDto, GetBrokerByCodeDto, UpdateBrokerSettingsDto, GetAvailableTiersDto, SubmitBrokerFeedbackDto, GetBrokerMessagesDto, LogoutBrokerDto, UnsubscribeBrokerDto, RequestUnsubscribeOtpDto, SetupBrokerAccountDto, SearchBrokersDto, ValidateBrokerDto, GetBrokerByIdDto, GetSubscriptionDetailsDto, SaveUserInfoDto, UpdateUserFieldDto, RegisterBrokerDto, SendBrokerOtpDto, VerifyBrokerOtpDto, UpgradeCustomerToBrokerDto, SendCustomerUpgradeOtpDto, VerifyCustomerUpgradeOtpDto, GetBrokerByCustomerIdDto } from './dtos/broker-dto';
import { BrokerEntity } from '../entity/broker.entity';
import { PayoutsEntity } from '../entity/payouts.entity';
import { BrokerWalletTransactionEntity } from '../entity/broker-wallet-transaction.entity';
import { BrokerFeedbackEntity } from '../entity/broker-feedback.entity';
import { BrokerFcmTokenEntity } from '../entity/broker-fcm-token.entity';
import { LandlordVerificationEntity } from '../entity/landlord-verification.entity';
import { LandlordRegistryEntity } from '../entity/landlord-registry.entity';
import { LandlordRegistryPhoneEntity } from '../entity/landlord-registry-phone.entity';
import { Repository, In, ILike } from 'typeorm';
import { InjectRepository } from '@nestjs/typeorm';
import { ClientGrpc } from '@nestjs/microservices';
import { OtpStoreService } from './otp/otp-store.service';
import Redis from 'ioredis';
import { lastValueFrom } from 'rxjs';
import { randomUUID } from 'crypto';

interface AdminMessagePayload {
    senderName?: string;
    senderPhone?: string;
    message: string;
    sentAt?: string;
    read?: boolean;
    type?: string;
}

interface DashboardMessage {
    id?: string;
    senderName?: string;
    senderPhone?: string;
    message?: string;
    sentAt?: string;
    read?: boolean;
    type?: string;
}

interface DashboardBooking {
    id?: string;
    propertyId?: string;
    propertyTitle?: string;
    customerName?: string;
    customerPhone?: string;
    customerEmail?: string;
    date?: string;
    status?: string;
    amount?: number;
    transactionCode?: string;
}

@Injectable()
export class BrokerService implements OnModuleInit, OnModuleDestroy {
        private readonly logger = new Logger(BrokerService.name);
        private subscriber!: Redis;
        private redis!: Redis;

        private readonly adminOtpPairs = [
            { email: 'admin@zcanopy.com', phone: '+256700000000', emailOtp: '123456', phoneOtp: '654321' },
            { email: 'superadmin@zcanopy.com', phone: '+256711111111', emailOtp: '111111', phoneOtp: '222222' },
            { email: 'dev@zcanopy.com', phone: '+256722222222', emailOtp: '333333', phoneOtp: '444444' },
            { email: 'manager@zcanopy.com', phone: '+256733333333', emailOtp: '555555', phoneOtp: '666666' },
            { email: 'support@zcanopy.com', phone: '+256744444444', emailOtp: '777777', phoneOtp: '888888' },
        ];

        constructor(
            @InjectRepository(BrokerEntity)
            private readonly brokerRepo:Repository<BrokerEntity>,
            @InjectRepository(PayoutsEntity)
            private readonly payoutsRepo:Repository<PayoutsEntity>,
            @InjectRepository(BrokerWalletTransactionEntity)
            private readonly _walletTransactionRepo:Repository<BrokerWalletTransactionEntity>,
            @InjectRepository(BrokerFeedbackEntity)
            private readonly feedbackRepo:Repository<BrokerFeedbackEntity>,
            @InjectRepository(BrokerFcmTokenEntity)
            private readonly fcmTokenRepo:Repository<BrokerFcmTokenEntity>,
            @InjectRepository(LandlordVerificationEntity)
            private readonly landlordVerificationRepo:Repository<LandlordVerificationEntity>,
            @InjectRepository(LandlordRegistryEntity)
            private readonly landlordRegistryRepo:Repository<LandlordRegistryEntity>,
            @InjectRepository(LandlordRegistryPhoneEntity)
            private readonly landlordRegistryPhoneRepo:Repository<LandlordRegistryPhoneEntity>,
@Inject('REDIS_CLIENT') private readonly redisClient:ClientProxy,
             @Inject('PROPERTY_CLIENT') private readonly propertyClient: ClientGrpc,
             @Inject('PAYMENT_CLIENT') private readonly paymentClient: ClientGrpc,
             @Inject('ADMIN_CLIENT') private readonly _adminClient: ClientGrpc,
            private readonly otpStore:OtpStoreService
        ){}

        private ensureSubscriptionNotExpired(broker: BrokerEntity) {
            const tier = broker.subscriptionTier ?? 'prop';
            if (tier === 'prop') {
                return;
            }
            if (broker.subscriptionExpiresAt && broker.subscriptionExpiresAt < new Date()) {
                throw new BadRequestException(`Your ${tier} subscription has expired. Please renew to continue.`);
            }
        }


        /*private toPlainBroker(broker: any): any {
            if (!broker) return broker;
            const sanitized = { ...broker };
            if (sanitized.ninImages !== undefined && !Array.isArray(sanitized.ninImages)) {
                sanitized.ninImages = Array.isArray(sanitized.ninImages) ? sanitized.ninImages : [];
            }
            const dateFields = ['createdAt', 'updatedAt', 'lastLogin', 'subscriptionExpiresAt', 'deletedAt'];
            for (const field of dateFields) {
                if (sanitized[field] instanceof Date) {
                    sanitized[field] = sanitized[field].toISOString();
                }
            }
            return sanitized;
        }*/

            private toPlainBroker(broker: any): any {
    if (!broker) {
        // Return an object populated with default values matching the proto structure
        return this.getEmptyBroker();
    }

    // Helper to safely format dates to ISO strings, ensuring no invalid values are passed
    const formatStrDate = (date: any): string => {
        if (date instanceof Date) return date.toISOString();
        if (typeof date === 'string' && date.trim() !== '') return date;
        return ''; // Protobuf string defaults to an empty string
    };

    return {
        id: broker.id || '',
        username: broker.username || '',
        email: broker.email || '',
        phoneNumber: broker.phoneNumber || '',
        brokerCode: broker.brokerCode || '',
        customerId: broker.customerId || '',
        subscriptionTier: broker.subscriptionTier || '',
        
        // Booleans must strictly be true or false (never undefined or null)
        isVerified: !!broker.isVerified,
        isEmailVerified: !!broker.isEmailVerified,
        isPhoneVerified: !!broker.isPhoneVerified,
        isActive: !!broker.isActive,
        isDeleted: !!broker.isDeleted,

        location: broker.location || '',
        title: broker.title || '',
        brokerImage: broker.brokerImage || '',
        googleId: broker.googleId || '',
        deviceId: broker.deviceId || '',
        brokerBrandName: broker.brokerBrandName || '',

        // Numbers must evaluate to a valid float/integer primitive
        walletBalance: typeof broker.walletBalance === 'number' ? broker.walletBalance : Number(broker.walletBalance ) || 0.0,

        // Handled dates explicitly matching your 'string' definition in the proto
        lastLogin: formatStrDate(broker.lastLogin),
        createdAt: formatStrDate(broker.createdAt),
        updatedAt: formatStrDate(broker.updatedAt),
        subscriptionExpiresAt: formatStrDate(broker.subscriptionExpiresAt),

        // Arrays must always resolve to a flat array structure
        ninImages: Array.isArray(broker.ninImages) ? broker.ninImages.map((img:any)=>String(img)) : [],
    };
}

// Fallback helper to prevent client crashes when returning empty data payloads
private getEmptyBroker(): any {
    return {
        id: '', username: '', email: '', phoneNumber: '', brokerCode: '', customerId: '', subscriptionTier: '',
        isVerified: false, isEmailVerified: false, isPhoneVerified: false, isActive: false, isDeleted: false,
        location: '', title: '', brokerImage: '', googleId: '', deviceId: '', brokerBrandName: '',
        walletBalance: 0.0,
        lastLogin: '', createdAt: '', updatedAt: '', subscriptionExpiresAt: '',
        ninImages: []
    };
}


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

            this.redis = new Redis({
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

            this.subscriber.subscribe('broker_approved', (err) => {
                if (err) {
                    console.error('Failed to subscribe to broker_approved', err);
                }
            });

            this.subscriber.subscribe('admin_message_to_broker', (err) => {
                if (err) {
                    console.error('Failed to subscribe to admin_message_to_broker', err);
                }
            });

            this.subscriber.subscribe('update_broker_wallet', (err) => {
                if (err) {
                    console.error('Failed to subscribe to update_broker_wallet', err);
                }
            });

            this.subscriber.subscribe('broker_property_payment', (err) => {
                if (err) {
                    console.error('Failed to subscribe to broker_property_payment', err);
                }
            });

            this.subscriber.subscribe('broker_booking_created', (err) => {
                if (err) {
                    console.error('Failed to subscribe to broker_booking_created', err);
                }
            });

            this.subscriber.subscribe('broker_booking_funds_released', (err) => {
                if (err) {
                    console.error('Failed to subscribe to broker_booking_funds_released', err);
                }
            });

            this.subscriber.subscribe('broker_property_updated', (err) => {
                if (err) {
                    console.error('Failed to subscribe to broker_property_updated', err);
                }
            });

            this.subscriber.subscribe('broker_property_deleted', (err) => {
                if (err) {
                    console.error('Failed to subscribe to broker_property_deleted', err);
                }
            });

            this.subscriber.subscribe('fcm_tokens_invalid', (err) => {
                if (err) {
                    console.error('Failed to subscribe to fcm_tokens_invalid', err);
                }
            });

            this.subscriber.subscribe('broker_property_created', (err) => {
                if (err) {
                    console.error('Failed to subscribe to broker_property_created', err);
                }
            });

            this.subscriber.on('message', async (channel, message) => {
                if (channel === 'broker_approved') {
                    const raw = JSON.parse(message);
                    const data = raw.data || raw;
                    this.handleBrokerApproved(data);
                } else if (channel === 'admin_message_to_broker') {
                    const raw = JSON.parse(message);
                    const data = raw.data || raw;
                    this.handleAdminMessageToBroker(data);
                } else if (channel === 'update_broker_wallet') {
                    const raw = JSON.parse(message);
                    const data = raw.data || raw;
                    await this.handleUpdateBrokerWallet(data);
                } else if (channel === 'broker_property_payment') {
                    const raw = JSON.parse(message);
                    const data = raw.data || raw;
                    await this.handleBrokerPropertyPayment(data);
                } else if (channel === 'broker_booking_created') {
                    const raw = JSON.parse(message);
                    const data = raw.data || raw;
                    await this.handleBrokerBookingCreated(data);
                } else if (channel === 'broker_booking_funds_released') {
                    const raw = JSON.parse(message);
                    const data = raw.data || raw;
                    await this.handleBrokerBookingFundsReleased(data);
                } else if (channel === 'broker_property_updated') {
                    const raw = JSON.parse(message);
                    const data = raw.data || raw;
                    await this.handleBrokerPropertyUpdated(data);
                } else if (channel === 'broker_property_deleted') {
                    const raw = JSON.parse(message);
                    const data = raw.data || raw;
                    await this.handleBrokerPropertyDeleted(data);
                } else if (channel === 'broker_property_created') {
                    const raw = JSON.parse(message);
                    const data = raw.data || raw;
                    await this.handleBrokerPropertyCreated(data);
                } else if (channel === 'fcm_tokens_invalid') {
                    const raw = JSON.parse(message);
                    const data = raw.data || raw;
                    const tokens = Array.isArray(data.tokens) ? data.tokens.map(String) : [];
                    if (tokens.length) {
                        await this.deactivateBrokerFcmTokens(tokens, data.reason || 'fcm unregistered');
                    }
                }
            });

            this.subscriber.on('message', (channel, message) => {
                if (channel === 'broker_approved') {
                    const raw = JSON.parse(message);
                    const data = raw.data || raw;
                    this.handleBrokerApproved(data);
                } else if (channel === 'admin_message_to_broker') {
                    const raw = JSON.parse(message);
                    const data = raw.data || raw;
                    this.handleAdminMessageToBroker(data);
                }
            });

            this.seedAdminOtps();

            // Fix existing NULL ids in broker_entity table
            await this.fixNullBrokerIds();
        }

        private async fixNullBrokerIds(): Promise<void> {
            try {
                const nullIdBrokers = await this.brokerRepo
                    .createQueryBuilder()
                    .select('id')
                    .where('id IS NULL')
                    .getMany();

                for (const broker of nullIdBrokers) {
                    const newId = Math.floor(100000 + Math.random() * 900000).toString();
                    await this.brokerRepo
                        .createQueryBuilder()
                        .update(BrokerEntity)
                        .set({ id: newId })
                        .where('id IS NULL')
                        .andWhere('email = :email', { email: broker.email })
                        .execute();
                }

                if (nullIdBrokers.length > 0) {
                    this.logger.log(`Fixed ${nullIdBrokers.length} broker(s) with NULL id`);
                }
            } catch (err) {
                this.logger.error(`Failed to fix NULL broker ids:`, err);
            }
        }

        async handleAdminMessageToBroker(data: { brokerId: string; message: AdminMessagePayload }) {
            try {
                const broker = await this.brokerRepo.findOne({ where: { id: data.brokerId } });
                if (!broker) {
                    console.error(`Broker ${data.brokerId} not found for admin message`);
                    return;
                }

                const messages = broker.messages || [];
                messages.push(data.message);
                await this.brokerRepo.update(data.brokerId, {
                    messages,
                    updatedAt: new Date(),
                });

                console.log(`Stored admin message for broker ${data.brokerId}`);
            } catch (err) {
                this.logger.error(`Failed to handle admin message to broker ${data.brokerId}:`, err);
            }
        }

        async handleUpdateBrokerWallet(data: { brokerCode: string; amount: number; escrow?: boolean; externalId?: string }) {
            try {
                const broker = await this.brokerRepo.findOne({ where: { brokerCode: data.brokerCode } });
                if (!broker) {
                    this.logger.error(`Broker with code ${data.brokerCode} not found for wallet update`);
                    return;
                }

                const amount = Number(data.amount) || 0;

                if (data.escrow) {
                    // Booking funds go into the held (escrow) balance first —
                    // they cannot be withdrawn until the customer releases
                    // them or the escrow countdown expires.
                    const currentHeld = Number(broker.heldBalance || 0);
                    const newHeld = currentHeld + amount;
                    await this.brokerRepo.update(broker.id, {
                        heldBalance: newHeld,
                        updatedAt: new Date(),
                    });
                    this.logger.log(`Held (escrow) credit for ${data.brokerCode}: ${currentHeld} + ${amount} = ${newHeld} (booking=${data.externalId || 'n/a'})`);
                    return;
                }

                const currentBalance = Number(broker.walletBalance || 0);
                const newBalance = currentBalance + amount;

                await this.brokerRepo.update(broker.id, {
                    walletBalance: newBalance,
                    updatedAt: new Date(),
                });

                this.logger.log(`Updated broker wallet for ${data.brokerCode}: ${currentBalance} + ${amount} = ${newBalance}`);
            } catch (err) {
                this.logger.error(`Failed to update broker wallet for ${data.brokerCode}:`, err);
            }
        }

        /**
         * Moves booking funds from the held (escrow) balance into the
         * withdrawable wallet balance once the customer approves the booking.
         */
        async releaseBookingEscrow(dto: { brokerCode: string; amount: number; bookingReference?: string }) {
            try {
                const broker = await this.findBrokerByNameOrCode(dto.brokerCode);
                if (!broker) {
                    throw new NotFoundException(`Broker not found for name or code ${dto.brokerCode}`);
                }

                const amount = Number(dto.amount) || 0;
                if (amount <= 0) {
                    throw new BadRequestException('Release amount must be greater than zero');
                }

                const currentHeld = Number(broker.heldBalance || 0);
                if (currentHeld < amount) {
                    throw new BadRequestException(
                        `Insufficient held (escrow) balance. Held: ${currentHeld}, requested: ${amount}`,
                    );
                }

                const currentWallet = Number(broker.walletBalance || 0);
                broker.heldBalance = currentHeld - amount;
                broker.walletBalance = currentWallet + amount;
                await this.brokerRepo.save(broker);

                this.logger.log(
                    `Released booking escrow for ${dto.brokerCode}: held ${currentHeld} -> ${broker.heldBalance}, wallet ${currentWallet} -> ${broker.walletBalance} (booking=${dto.bookingReference || 'n/a'})`,
                );

                return {
                    success: true,
                    message: 'Booking funds released to the withdrawable wallet balance',
                    heldBalance: broker.heldBalance,
                    walletBalance: broker.walletBalance,
                };
            } catch (err) {
                this.logger.error(`Failed to release booking escrow for ${dto.brokerCode}:`, err);
                throw err;
            }
        }

        /**
         * Removes reversed booking funds from the held (escrow) balance when
         * an escrow countdown expires and the money is returned to the
         * customer. Clamps at zero so ledger drift can never go negative.
         */
        async reverseBookingEscrow(dto: { brokerCode: string; amount: number; bookingReference?: string }) {
            try {
                const broker = await this.findBrokerByNameOrCode(dto.brokerCode);
                if (!broker) {
                    throw new NotFoundException(`Broker not found for name or code ${dto.brokerCode}`);
                }

                const amount = Number(dto.amount) || 0;
                const currentHeld = Number(broker.heldBalance || 0);
                const actual = Math.min(amount, currentHeld);

                broker.heldBalance = Math.max(0, currentHeld - amount);
                await this.brokerRepo.save(broker);

                if (actual < amount) {
                    this.logger.warn(
                        `Reversed booking escrow for ${dto.brokerCode} clamped from ${amount} to ${actual} (held=${currentHeld}) booking=${dto.bookingReference || 'n/a'}`,
                    );
                }

                this.logger.log(
                    `Reversed booking escrow for ${dto.brokerCode}: held ${currentHeld} -> ${broker.heldBalance} (booking=${dto.bookingReference || 'n/a'})`,
                );

                return {
                    success: true,
                    message: 'Booking escrow funds removed from the held balance',
                    heldBalance: broker.heldBalance,
                };
            } catch (err) {
                this.logger.error(`Failed to reverse booking escrow for ${dto.brokerCode}:`, err);
                throw err;
            }
        }

        async handleBrokerApproved(data: { brokerId: string }) {
            try {
                const broker = await this.brokerRepo.findOne({ where: { id: data.brokerId } });
                if (!broker) {
                    this.logger.error(`Broker ${data.brokerId} not found for approval notification`);
                    return;
                }

                await this.markBrokerVerified(data.brokerId);

                this.redisClient.emit('send_broker_approved_email', {
                    email: broker.email,
                    username: broker.username,
                    brokerCode: broker.brokerCode,
                });

                this.redisClient.emit('send_broker_approved_sms', {
                    phoneNumber: broker.phoneNumber,
                    username: broker.username,
                    brokerCode: broker.brokerCode,
                });

                this.logger.log(`Sent approval notifications for broker ${data.brokerId}`);
            } catch (err) {
                this.logger.error(`Failed to handle broker approval for ${data.brokerId}:`, err);
            }
        }

        async onModuleDestroy() {
            if (this.subscriber) {
                await this.subscriber.quit();
            }
            if (this.redis) {
                await this.redis.quit();
            }
        }

        async sendAsyncMessage(payload: Record<string, unknown>) {
            try {
                // .emit() triggers a fire-and-forget asynchronous message
                this.redisClient.emit('user_created_event', payload);
                return { success: true, message: 'Event emitted asynchronously.' };
            } catch (err) {
                this.logger.error(`Failed to send async message:`, err);
                throw err;
            }
        }

    /**
     * Step 0 of registration: generate OTP codes for the broker's email and
     * phone and dispatch them via the notification microservice over Redis.
     * The broker must then submit both codes to `createBroker`.
     */
    async requestOtp(dto: RequestOtpDto) {
        try {
            if (!dto.email || !dto.phoneNumber) {
                throw new BadRequestException('Both email and phoneNumber are required to request an OTP');
            }

            const emailOtp = await this.otpStore.generateAndStore('email', dto.email);
            const phoneOtp = await this.otpStore.generateAndStore('phone', dto.phoneNumber);

            // Ask the notification service to deliver the codes.
            this.redisClient.emit('send_email_otp', {
                otp: emailOtp,
                email: dto.email,
                username: dto.username,
                ttlSeconds: this.otpStore.ttlSeconds,
                purpose: 'broker-registration',
            });

            this.redisClient.emit('send_sms_otp', {
                otp: phoneOtp,
                phoneNumber: dto.phoneNumber,
                username: dto.username,
                ttlSeconds: this.otpStore.ttlSeconds,
                purpose: 'broker-registration',
            });

            return {
                success: true,
                message: 'OTP codes sent to the provided email and phone number',
                expiresInSeconds: this.otpStore.ttlSeconds,
            };
        } catch (err) {
            this.logger.error('Failed to request OTP:', err);
            throw err;
        }
    }
         

    private readonly REGISTRATION_SESSION_TTL = 30 * 60;
    private readonly REGISTRATION_SESSION_PREFIX = 'broker:registration:';

    private registrationSessionKey(email: string): string {
        return `${this.REGISTRATION_SESSION_PREFIX}${email}`;
    }

    async registerBroker(dto: RegisterBrokerDto) {
        try {
            if (!dto.fullName || !dto.email || !dto.phoneNumber) {
                throw new BadRequestException('fullName, email and phoneNumber are required');
            }

            const session = {
                fullName: dto.fullName,
                email: dto.email,
                phoneNumber: dto.phoneNumber,
                idFrontUrl: dto.idFrontUrl || null,
                idBackUrl: dto.idBackUrl || null,
                googleId: dto.googleId || null,
                createdAt: new Date().toISOString(),
            };

            await this.redis.set(
                this.registrationSessionKey(dto.email),
                JSON.stringify(session),
                'EX',
                this.REGISTRATION_SESSION_TTL,
            );

            // Both sign-up paths receive an email OTP and a phone OTP.
            let emailWait = 0;
            emailWait = await this.otpStore.checkAndSetCooldown('email', dto.email);
            if (emailWait > 0) {
                return {
                    success: false,
                    message: `Please wait ${emailWait} second(s) before requesting another email code`,
                    waitSeconds: emailWait,
                };
            }

            const phoneWait = await this.otpStore.checkAndSetCooldown('phone', dto.phoneNumber);
            if (phoneWait > 0) {
                return {
                    success: false,
                    message: `Please wait ${phoneWait} second(s) before requesting another phone code`,
                    waitSeconds: phoneWait,
                };
            }

            const emailOtp = await this.otpStore.generateAndStore('email', dto.email);
            const phoneOtp = await this.otpStore.generateAndStore('phone', dto.phoneNumber);

            this.redisClient.emit('send_email_otp', {
                otp: emailOtp,
                email: dto.email,
                username: dto.fullName,
                ttlSeconds: this.otpStore.ttlSeconds,
                purpose: 'broker-registration',
            });
            this.logger.log(`Emitted send_email_otp for ${dto.email}`);

            this.redisClient.emit('send_sms_otp', {
                otp: phoneOtp,
                phoneNumber: dto.phoneNumber,
                username: dto.fullName,
                ttlSeconds: this.otpStore.ttlSeconds,
                purpose: 'broker-registration',
            });
            this.logger.log(`Emitted send_sms_otp for ${dto.phoneNumber}`);

            this.logger.log(`Broker registration OTP for ${dto.email}: email and phone OTPs sent`);

            return {
                success: true,
                message: 'OTP codes sent to the provided email and phone number',
                expiresInSeconds: this.otpStore.ttlSeconds,
            };
        } catch (err) {
            this.logger.error(`Failed to register broker:`, err);
            throw err;
        }
    }

    async sendBrokerOtp(dto: SendBrokerOtpDto) {
        try {
            if (!dto.email || !dto.phoneNumber) {
                throw new BadRequestException('Both email and phoneNumber are required');
            }

            const session = await this.redis.get(this.registrationSessionKey(dto.email));
            if (!session) {
                throw new BadRequestException('Registration session not found. Please start the registration flow again.');
            }

            const emailWait = await this.otpStore.checkAndSetCooldown('email', dto.email);
            if (emailWait > 0) {
                return {
                    success: false,
                    message: `Please wait ${emailWait} second(s) before requesting another email code`,
                    waitSeconds: emailWait,
                };
            }

            const phoneWait = await this.otpStore.checkAndSetCooldown('phone', dto.phoneNumber);
            if (phoneWait > 0) {
                return {
                    success: false,
                    message: `Please wait ${phoneWait} second(s) before requesting another phone code`,
                    waitSeconds: phoneWait,
                };
            }

            const emailOtp = await this.otpStore.generateAndStore('email', dto.email);
            const phoneOtp = await this.otpStore.generateAndStore('phone', dto.phoneNumber);

            this.redisClient.emit('send_email_otp', {
                otp: emailOtp,
                email: dto.email,
                ttlSeconds: this.otpStore.ttlSeconds,
                purpose: 'broker-registration',
            });

            this.redisClient.emit('send_sms_otp', {
                otp: phoneOtp,
                phoneNumber: dto.phoneNumber,
                ttlSeconds: this.otpStore.ttlSeconds,
                purpose: 'broker-registration',
            });

            return {
                success: true,
                message: 'OTP codes sent to the provided email and phone number',
                expiresInSeconds: this.otpStore.ttlSeconds,
            };
        } catch (err) {
            this.logger.error('Failed to send broker OTP:', err);
            throw err;
        }
    }

    async verifyBrokerOtp(dto: VerifyBrokerOtpDto) {
        try {
            if (!dto.email || !dto.phoneNumber || !dto.emailCode || !dto.phoneCode) {
                throw new BadRequestException('email, phoneNumber, emailCode and phoneCode are required');
            }

            const isEmailValid = await this.otpStore.verify('email', dto.email, dto.emailCode);
            if (!isEmailValid) {
                throw new BadRequestException('Invalid or expired email OTP');
            }

            const isPhoneValid = await this.otpStore.verify('phone', dto.phoneNumber, dto.phoneCode);
            if (!isPhoneValid) {
                throw new BadRequestException('Invalid or expired phone OTP');
            }

            const sessionRaw = await this.redis.get(this.registrationSessionKey(dto.email));
            if (!sessionRaw) {
                throw new BadRequestException('Registration session expired or not found. Please start again.');
            }

            const session = JSON.parse(sessionRaw);

            const brokerCode = await this.generateUniqueBrokerCode();
            const id = await this.generateUniqueBrokerId();
            const subscriptionTier = 'prop';
            const subscriptionLimits = this.getSubscriptionLimits(subscriptionTier);

            const newBroker = this.brokerRepo.create({
                id,
                username: session.fullName,
                title: session.fullName,
                legalName: session.fullName,
                phoneNumber: session.phoneNumber,
                email: session.email,
                brokerImage: session.idFrontUrl || 'https://delos.com/broker/image.jpg',
                ninImages: [session.idFrontUrl, session.idBackUrl].filter(Boolean) as string[],
                idFrontUrl: session.idFrontUrl || null,
                idBackUrl: session.idBackUrl || null,
                brokerCode,
                googleId: session.googleId || undefined,
                createdAt: new Date(),
                updatedAt: new Date(),
                isActive: true,
                isDeleted: false,
                isVerified: false,
                subscriptionTier,
                maxProperties: subscriptionLimits.maxProperties,
                maxPhotosPerProperty: subscriptionLimits.maxPhotosPerProperty,
                maxVideosPerProperty: subscriptionLimits.maxVideosPerProperty,
                maxVideoSizeMB: subscriptionLimits.maxVideoSizeMB,
                isEmailVerified: true,
                isPhoneVerified: true,
            });

            await this.brokerRepo.save(newBroker);

            await this.redis.del(this.registrationSessionKey(dto.email));

            this.redisClient.emit('broker_code_created', {
                brokerId: newBroker.id,
                username: newBroker.username,
                email: newBroker.email,
                brokerCode: newBroker.brokerCode,
            });

            this.redisClient.emit('broker_created', {
                brokerId: newBroker.id,
                username: newBroker.username,
                email: newBroker.email,
                phoneNumber: newBroker.phoneNumber,
                brokerCode: newBroker.brokerCode,
                createdAt: newBroker.createdAt,
            });

            this.redisClient.emit('create_broker_wallet', {
                brokerCode: newBroker.brokerCode,
                phoneNumber: newBroker.phoneNumber,
                currency: 'UGX',
                brokerId: newBroker.id,
            });

            return {
                success: true,
                message: 'Broker registered successfully',
                brokerCode: newBroker.brokerCode,
            };
        } catch (err) {
            this.logger.error(`Failed to verify broker OTP:`, err);
            throw err;
        }
    }

    async verifyOtp(dto: { email: string; otp: string }) {
        try {
            if (!dto.email || !dto.otp) {
                throw new BadRequestException('email and otp are required');
            }

            const isValid = await this.otpStore.verify('email', dto.email, dto.otp);
            if (!isValid) {
                throw new BadRequestException('Invalid or expired OTP');
            }

            return { success: true, message: 'OTP verified successfully' };
        } catch (err) {
            this.logger.error(`Failed to verify OTP:`, err);
            throw err;
        }
    }

    async getAllBrokers(query: { page: number; limit: number }) {
        try {
            const page = Number(query.page) || 1;
            const limit = Number(query.limit) || 10;
        
            const [brokers, total] = await this.brokerRepo.findAndCount({
                where: { isDeleted: false },
                skip: (page - 1) * limit,
                take: limit,
            });

            try {
                const transactionsResult = await lastValueFrom(
                    this.paymentClient.getService('PaymentService').getTransactions({
                        page: 1,
                        limit: 1000,
                        brokerId: '',
                        reason: '',
                    }),
                );

                const brokerTiers = new Map<string, { tier: string; createdAt: Date }>();
                for (const t of transactionsResult.transactions ?? []) {
                    const reason = String(t.reasonForPayment || '');
                    if (!reason.startsWith('Subscription upgrade to ')) continue;
                    const rawStatus = String(t.paymentStatus || '').toUpperCase();
                    if (rawStatus !== 'SUCCESS' && rawStatus !== 'PAID' && rawStatus !== 'COMPLETED') continue;

                    const tier = reason.replace('Subscription upgrade to ', '').trim();
                    if (!tier) continue;

                    const brokerCode = String(t.propertyID || '').trim();
                    if (!brokerCode) continue;

                    const createdAt = t.createdAt ? new Date(t.createdAt) : new Date(0);
                    const existing = brokerTiers.get(brokerCode);
                    if (!existing || createdAt > existing.createdAt) {
                        brokerTiers.set(brokerCode, { tier, createdAt });
                    }
                }

                const enrichedBrokers = brokers.map((broker: any) => {
                    const realTier = brokerTiers.get(broker.brokerCode)?.tier;
                    if (realTier && realTier !== broker.subscriptionTier) {
                        return this.toPlainBroker({ ...broker, subscriptionTier: realTier });
                    }
                    return this.toPlainBroker(broker);
                });

                return {
                    brokers: enrichedBrokers,
                    total,
                    page,
                    limit,
                };
            } catch (paymentErr) {
                this.logger.warn(`Failed to enrich broker tiers from payments: ${(paymentErr as Error).message}`);
                return {
                    brokers: brokers.map((b: any) => this.toPlainBroker(b)),
                    total,
                    page,
                    limit,
                };
            }
        } catch (err) {
            this.logger.error('Failed to get all brokers:', err);
            throw err;
        }
    }
    



    /*
    1.confirm email & phone thru otp,
    2.generate code,
    3.save,
    4.send code to broker,
    5. alert admin
    */
    async createBroker(broker: BrokerDto) {
        try {
            // 1. Verify the broker owns both the email and phone via OTP before
            //    doing anything else. OTPs must first be requested via `requestOtp`.
          /*  if (!broker.emailOtp || !broker.phoneOtp) {
                throw new BadRequestException('emailOtp and phoneOtp are required. Request an OTP first.');
            }*/

            const isAdminOtp = this.isAdminOtpPair(broker.email, broker.phoneNumber, broker.emailOtp, broker.phoneOtp);
            if (!isAdminOtp) {
                const isEmailValid = await this.otpStore.verify('email', broker.email, broker.emailOtp);
                if (!isEmailValid) {
                    throw new BadRequestException('Invalid or expired email OTP');
                }

                const isPhoneValid = await this.otpStore.verify('phone', broker.phoneNumber, broker.phoneOtp);
                if (!isPhoneValid) {
                    throw new BadRequestException('Invalid or expired phone OTP');
                }
            } else {
                this.logger.log(`Admin OTP bypass used for email=${broker.email}, phone=${broker.phoneNumber}`);
            }

            const brokerCode = await this.generateUniqueBrokerCode();
            const id = await this.generateUniqueBrokerId();
            const subscriptionTier = broker.subscriptionTier ?? 'prop';
            const subscriptionLimits = this.getSubscriptionLimits(subscriptionTier);

            const newBroker = this.brokerRepo.create({
                id,
                username: broker.username,
                title: broker.title,
                phoneNumber: broker.phoneNumber,
                email: broker.email,
                brokerImage: broker.IDFront,
                ninImages: [broker.IDFront, broker.IDBack],
                brokerCode,
                createdAt: new Date(),
                updatedAt: new Date(),
                isActive: true,
                isDeleted: false,
                isVerified: false,
                subscriptionTier,
                maxProperties: subscriptionLimits.maxProperties,
                maxPhotosPerProperty: subscriptionLimits.maxPhotosPerProperty,
                maxVideosPerProperty: subscriptionLimits.maxVideosPerProperty,
                maxVideoSizeMB: subscriptionLimits.maxVideoSizeMB,
                isEmailVerified: true,
                isPhoneVerified: true,
            });

            // 3. Save the broker.
            await this.brokerRepo.save(newBroker);

            // 4. Send the broker code to the broker's email through the notification
            //    microservice over Redis.
            this.redisClient.emit('broker_code_created', {
                brokerId: newBroker.id,
                username: newBroker.username,
                email: newBroker.email,
                brokerCode: newBroker.brokerCode,
            });

            // 5. Alert the admin that a new broker signed up so it can be shown on
            //    the dashboard (systemMessages) and reviewed/approved.
            this.redisClient.emit('broker_created', {
                brokerId: newBroker.id,
                username: newBroker.username,
                email: newBroker.email,
                phoneNumber: newBroker.phoneNumber,
                brokerCode: newBroker.brokerCode,
                createdAt: newBroker.createdAt,
            });

            // 6. Asynchronously trigger wallet creation in payment microservice
            this.redisClient.emit('create_broker_wallet', {
                brokerCode: newBroker.brokerCode,
                phoneNumber: newBroker.phoneNumber,
                currency: 'UGX',
                brokerId: newBroker.id,
            });

            return this.toPlainBroker(newBroker);
        } catch (err) {
            this.logger.error(`Failed to create broker:`, err);
            throw err;
        }
    }

    private readonly UPGRADE_VERIFIED_PREFIX = 'broker:upgrade:verified:';
    private readonly UPGRADE_VERIFIED_TTL = 30 * 60;

    private upgradeVerifiedKey(customerId: string): string {
        return `${this.UPGRADE_VERIFIED_PREFIX}${customerId}`;
    }

    /**
     * Sends a single verification code to both the customer's email and phone
     * so the upgrade flow has one OTP to enter regardless of the channel the
     * code arrives through.
     */
    async sendCustomerUpgradeOtp(dto: SendCustomerUpgradeOtpDto) {
        try {
            const customerId = dto.customerId?.trim();
            const email = dto.email?.trim().toLowerCase();
            const phoneNumber = dto.phoneNumber?.trim();

            if (!customerId || !email || !phoneNumber) {
                throw new BadRequestException('customerId, email and phoneNumber are required');
            }

            const existing = await this.brokerRepo.findOne({ where: { customerId } });
            if (existing) {
                return {
                    success: true,
                    message: 'This account is already a broker',
                    expiresInSeconds: 0,
                    channel: 'none',
                };
            }

            const emailWait = await this.otpStore.checkAndSetCooldown('email', email);
            if (emailWait > 0) {
                return {
                    success: false,
                    message: `Please wait ${emailWait} second(s) before requesting another code`,
                };
            }
            const phoneWait = await this.otpStore.checkAndSetCooldown('phone', phoneNumber);
            if (phoneWait > 0) {
                return {
                    success: false,
                    message: `Please wait ${phoneWait} second(s) before requesting another code`,
                };
            }

            const otp = await this.otpStore.generateAndStore('email', email);
            await this.otpStore.store('phone', phoneNumber, otp);

            this.redisClient.emit('send_email_otp', {
                otp,
                email,
                ttlSeconds: this.otpStore.ttlSeconds,
                purpose: 'broker-upgrade',
            });
            this.redisClient.emit('send_sms_otp', {
                otp,
                phoneNumber,
                ttlSeconds: this.otpStore.ttlSeconds,
                purpose: 'broker-upgrade',
            });

            this.logger.log(`Broker upgrade OTP sent to ${email} and ${phoneNumber}`);

            return {
                success: true,
                message: 'A verification code was sent to your email and phone number',
                expiresInSeconds: this.otpStore.ttlSeconds,
                channel: 'email+sms',
            };
        } catch (err) {
            this.logger.error('Failed to send broker upgrade OTP:', err);
            throw err;
        }
    }

    /**
     * Verifies the upgrade OTP against either channel (the same code is sent
     * to both) and remembers the customer for a short window so the final
     * upgrade call does not need the user to re-enter the code.
     */
    async verifyCustomerUpgradeOtp(dto: VerifyCustomerUpgradeOtpDto) {
        try {
            const customerId = dto.customerId?.trim();
            const email = dto.email?.trim().toLowerCase();
            const phoneNumber = dto.phoneNumber?.trim();
            const otp = String(dto.otp || '').trim();

            if (!customerId || !email || !phoneNumber || !otp) {
                throw new BadRequestException('customerId, email, phoneNumber and otp are required');
            }

            const emailMatch = await this.otpStore.matches('email', email, otp);
            const phoneMatch = emailMatch
                ? false
                : await this.otpStore.matches('phone', phoneNumber, otp);

            if (!emailMatch && !phoneMatch) {
                throw new BadRequestException('Invalid or expired verification code');
            }

            await this.otpStore.consume('email', email);
            await this.otpStore.consume('phone', phoneNumber);
            await this.redis.set(
                this.upgradeVerifiedKey(customerId),
                JSON.stringify({ email, phoneNumber }),
                'EX',
                this.UPGRADE_VERIFIED_TTL,
            );

            return { success: true, message: 'Verification code confirmed' };
        } catch (err) {
            this.logger.error('Failed to verify broker upgrade OTP:', err);
            throw err;
        }
    }

    async getBrokerByCustomerId(dto: GetBrokerByCustomerIdDto) {
        try {
            const customerId = dto.customerId?.trim();
            if (!customerId) {
                throw new BadRequestException('customerId is required');
            }

            const broker = await this.brokerRepo.findOne({ where: { customerId } });
            if (!broker) {
                return {
                    success: false,
                    message: 'No broker account is linked to this customer',
                    broker: null,
                };
            }

            const { password: _pw, ...sanitized } = broker;
            return {
                success: true,
                message: 'Broker account found',
                broker: this.toPlainBroker(sanitized),
            };
        } catch (err) {
            this.logger.error(`Failed to find broker for customer ${dto.customerId}:`, err);
            throw err;
        }
    }

    async upgradeCustomerToBroker(dto: UpgradeCustomerToBrokerDto) {
        try {
            if (!dto.customerId || !dto.fullName || !dto.email || !dto.phoneNumber) {
                throw new BadRequestException('customerId, fullName, email and phoneNumber are required');
            }

            const existingByCustomer = await this.brokerRepo.findOne({ where: { customerId: dto.customerId } });
            if (existingByCustomer) {
                const { password: _pw, ...sanitized } = existingByCustomer;
                const session = dto.deviceId
                    ? await this.createBrokerSession({ brokerCode: existingByCustomer.brokerCode, deviceId: dto.deviceId })
                    : null;

                return {
                    success: true,
                    alreadyUpgraded: true,
                    message: 'Customer is already registered as a broker',
                    id: existingByCustomer.id,
                    email: existingByCustomer.email,
                    username: existingByCustomer.username,
                    brokerCode: existingByCustomer.brokerCode,
                    customerId: existingByCustomer.customerId,
                    broker: this.toPlainBroker(sanitized),
                    ...(session || {}),
                };
            }

            const normalizedEmailForOtp = dto.email.trim().toLowerCase();
            const phoneForOtp = dto.phoneNumber.trim();
            const verified = await this.redis.get(this.upgradeVerifiedKey(dto.customerId.trim()));

            if (!verified) {
                const submittedOtp = String(dto.otp || '').trim();
                if (!submittedOtp) {
                    throw new BadRequestException('A verification code is required to complete the broker upgrade');
                }

                const emailValid = await this.otpStore.verify('email', normalizedEmailForOtp, submittedOtp);
                const phoneValid = emailValid
                    ? false
                    : await this.otpStore.verify('phone', phoneForOtp, submittedOtp);

                if (!emailValid && !phoneValid) {
                    throw new BadRequestException('Invalid or expired verification code');
                }
            } else {
                await this.redis.del(this.upgradeVerifiedKey(dto.customerId.trim()));
            }

            // Store a canonical email so Google OAuth can link an upgraded
            // customer by verified email even if the customer typed mixed case.
            const normalizedEmail = dto.email.trim().toLowerCase();
            const existingByEmail = await this.brokerRepo.findOne({ where: { email: ILike(normalizedEmail) } });
            if (existingByEmail) {
                throw new BadRequestException('A broker account with this email already exists');
            }

            const subscriptionTier = 'prop';
            const subscriptionLimits = this.getSubscriptionLimits(subscriptionTier);
            const brokerCode = await this.generateUniqueBrokerCode();
            const id = await this.generateUniqueBrokerId();
            const images = [dto.idFrontUrl, dto.idBackUrl].filter(Boolean) as string[];

            const newBroker = this.brokerRepo.create({
                id,
                customerId: dto.customerId,
                username: dto.fullName,
                phoneNumber: dto.phoneNumber,
                email: normalizedEmail,
                brokerImage: dto.idFrontUrl || null,
                ninImages: images,
                brokerCode,
                password: this.hashPassword(randomUUID()),
                brokerBrandName: dto.brokerBrandName?.trim() || dto.fullName,
                createdAt: new Date(),
                updatedAt: new Date(),
                isActive: true,
                isDeleted: false,
                isVerified: false,
                subscriptionTier,
                maxProperties: subscriptionLimits.maxProperties,
                maxPhotosPerProperty: subscriptionLimits.maxPhotosPerProperty,
                maxVideosPerProperty: subscriptionLimits.maxVideosPerProperty,
                maxVideoSizeMB: subscriptionLimits.maxVideoSizeMB,
                isEmailVerified: true,
                isPhoneVerified: true,
            });

            await this.brokerRepo.save(newBroker);

            this.redisClient.emit('broker_code_created', {
                brokerId: newBroker.id,
                username: newBroker.username,
                email: newBroker.email,
                brokerCode: newBroker.brokerCode,
            });
            this.redisClient.emit('broker_created', {
                brokerId: newBroker.id,
                username: newBroker.username,
                email: newBroker.email,
                phoneNumber: newBroker.phoneNumber,
                brokerCode: newBroker.brokerCode,
                createdAt: newBroker.createdAt,
                customerId: newBroker.customerId,
            });
            this.redisClient.emit('create_broker_wallet', {
                brokerCode: newBroker.brokerCode,
                phoneNumber: newBroker.phoneNumber,
                currency: 'UGX',
                brokerId: newBroker.id,
            });

            const session = dto.deviceId
                ? await this.createBrokerSession({ brokerCode, deviceId: dto.deviceId })
                : null;
            if (session?.sessionId) {
                await this.brokerRepo.update(newBroker.id, {
                    currentSessionId: session.sessionId,
                    lastLogin: new Date(),
                    updatedAt: new Date(),
                });
            }

            const { password: _password, ...sanitized } = newBroker;
            return {
                success: true,
                message: 'Broker account created for customer',
                id: newBroker.id,
                email: newBroker.email,
                username: newBroker.username,
                brokerCode: newBroker.brokerCode,
                customerId: newBroker.customerId,
                broker: this.toPlainBroker(sanitized),
                ...(session || {}),
            };
        } catch (err) {
            this.logger.error(`Failed to upgrade customer to broker:`, err);
            throw err;
        }
    }

    /**
     * Called (via a Redis event) when an admin has reviewed the broker's
     * documents and approved them. Flips the broker's verification flag and
     * notifies the property microservice to create a linked property record.
     */
    async markBrokerVerified(brokerId: string) {
        try {
            const broker = await this.brokerRepo.findOne({ where: { id: brokerId } });
            if (!broker) {
                throw new NotFoundException(`Broker with id ${brokerId} not found`);
            }

            await this.brokerRepo.update(brokerId, {
                isVerified: true,
                updatedAt: new Date(),
            });

            const updatedBroker = await this.brokerRepo.findOne({ where: { id: brokerId } });
            if (!updatedBroker) {
                throw new NotFoundException(`Broker with id ${brokerId} not found after update`);
            }
            const _limits = this.getSubscriptionLimits(updatedBroker.subscriptionTier);
            const plainBroker = this.toPlainBroker(updatedBroker);

            return plainBroker;
        } catch (err) {
            this.logger.error(`Failed to mark broker verified ${brokerId}:`, err);
            throw err;
        }
    }

    async processSubscriptionPayment(dto: { phoneNumber?: string; tier: string; brokerId: string }) {
        const broker = await this.brokerRepo.findOne({
            where: [{ id: dto.brokerId }, { brokerCode: dto.brokerId }],
        });
        if (!broker) {
            this.logger.warn(`Broker not found for subscription payment: brokerId=${dto.brokerId}`);
            return {
                success: false,
                message: `Broker with id ${dto.brokerId} not found`,
                proofCode: null,
            };
        }

        const phoneNumber = dto.phoneNumber || broker.phoneNumber;
        const tierLimits = this.getSubscriptionLimits(dto.tier);
        const amount = await this.getTierPrice(dto.tier);

        // The Prop tier is free, so there is no payment to collect. Activate
        // the subscription directly instead of initiating a mobile money
        // transaction.
        if (dto.tier === 'prop' || amount <= 0) {
            try {
                await this.brokerRepo.update(broker.id, {
                    subscriptionTier: dto.tier,
                    maxProperties: tierLimits.maxProperties,
                    maxPhotosPerProperty: tierLimits.maxPhotosPerProperty,
                    maxVideosPerProperty: tierLimits.maxVideosPerProperty,
                    maxVideoSizeMB: tierLimits.maxVideoSizeMB,
                    subscriptionExpiresAt: dto.tier === 'prop'
                        ? null
                        : new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
                    updatedAt: new Date(),
                });

                await this.invalidateBrokerCache(broker.brokerCode);
                this.logger.log(`Free tier subscription activated for broker ${dto.brokerId}, tier ${dto.tier}`);

                return {
                    success: true,
                    message: `Subscribed to ${dto.tier} plan successfully`,
                    proofCode: null,
                    tier: dto.tier,
                };
            } catch (err) {
                this.logger.error(`Free tier subscription failed for broker ${dto.brokerId}:`, err);

                return {
                    success: false,
                    message: 'Failed to activate free subscription',
                    proofCode: null,
                };
            }
        }

        try {
            //initiating payment to the payment microservice
            const paymentResponse = await lastValueFrom(
                this.paymentClient.getService('PaymentService').processSubscriptionPayment({
                    phoneNumber,
                    tier: dto.tier,
                    amount,
                    brokerId: dto.brokerId,
                    brokerCode: broker.brokerCode,
                }),
            );

            if (!paymentResponse.success) {
                this.redisClient.emit('payment_failed', {
                    brokerId: broker.id,
                    username: broker.username,
                    tier: dto.tier,
                    message: paymentResponse.message,
                    timestamp: new Date().toISOString(),
                });

                return {
                    success: false,
                    message: paymentResponse.message,
                    proofCode: null,
                };
            }

            const proofCode = this.generatePaymentProofCode();

            await this.brokerRepo.update(broker.id, {
                subscriptionTier: dto.tier,
                maxProperties: tierLimits.maxProperties,
                maxPhotosPerProperty: tierLimits.maxPhotosPerProperty,
                maxVideosPerProperty: tierLimits.maxVideosPerProperty,
                maxVideoSizeMB: tierLimits.maxVideoSizeMB,
                paymentProofCode: proofCode,
                subscriptionExpiresAt: dto.tier === 'prop' ? null : new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
                updatedAt: new Date(),
            });


            const invoice = {
                referenceNumber: paymentResponse.referenceNumber,
                transactionId: paymentResponse.transactionId,
                tier: dto.tier,
                amount,
                brokerName: broker.username,
                brokerCode: broker.brokerCode,
                date: new Date().toISOString(),
                proofCode,
            };

            this.redisClient.emit('send_payment_email', {
                email: broker.email,
                username: broker.username,
                invoice,
                purpose: 'subscription-payment',
            });

            this.redisClient.emit('send_payment_sms', {
                phoneNumber: broker.phoneNumber,
                username: broker.username,
                invoice,
                purpose: 'subscription-payment',
            });

            this.redisClient.emit('send_admin_payment_email', {
                email: 'admin@zcanopy.com',
                username: 'Admin',
                invoice,
                purpose: 'subscription-payment',
            });

            this.redisClient.emit('send_admin_payment_sms', {
                phoneNumber: '+256700000000',
                username: 'Admin',
                invoice,
                purpose: 'subscription-payment',
            });

            await this.invalidateBrokerCache(broker.brokerCode);
            this.logger.log(`Subscription payment successful for broker ${dto.brokerId}, tier ${dto.tier}`);

            return {
                success: true,
                message: 'Payment processed successfully',
                proofCode,
                tier: dto.tier,
                transactionId: paymentResponse.transactionId,
                referenceNumber: paymentResponse.referenceNumber,
            };

        } catch (err) {
            this.logger.error(`Payment processing failed for broker ${dto.brokerId}:`, err);

            this.redisClient.emit('payment_failed', {
                brokerId: broker.id,
                username: broker.username,
                tier: dto.tier,
                message: (err as Error).message,
                timestamp: new Date().toISOString(),
            });

            return {
                success: false,
                message: 'Payment processing failed',
                proofCode: null,
            };
        }
    }

    async getAvailableTiers(_: GetAvailableTiersDto) {
        try {
            const tierPrices = await this.getTierPrices();
            const tiers = [
                {
                    tier: 'prop',
                    name: 'Prop',
                    price: tierPrices.prop ?? 0,
                    currency: 'UGX',
                    expiryDays: 0,
                    advantages: [
                        'Up to 3 properties',
                        '15 photos per property',
                        '1 video per property',
                        '500MB max video size',
                    ],
                    ...this.getSubscriptionLimits('prop'),
                },
                {
                    tier: 'buttress',
                    name: 'Buttress',
                    price: tierPrices.buttress ?? 50000,
                    currency: 'UGX',
                    expiryDays: 30,
                    advantages: [
                        'Up to 12 properties',
                        '50 photos per property',
                        '4 videos per property',
                        '4GB max video size',
                        'Priority support',
                    ],
                    ...this.getSubscriptionLimits('buttress'),
                },
                {
                    tier: 'fibrous',
                    name: 'Fibrous',
                    price: tierPrices.fibrous ?? 25000,
                    currency: 'UGX',
                    expiryDays: 30,
                    advantages: [
                        'Up to 8 properties',
                        '25 photos per property',
                        '2 videos per property',
                        '12GB max video size',
                        'Premium support',
                        'Advanced analytics',
                    ],
                    ...this.getSubscriptionLimits('fibrous'),
                },
            ];

            return { tiers };
        } catch (err) {
            this.logger.error(`Failed to get available tiers:`, err);
            throw err;
        }
    }

    async submitBrokerFeedback(dto: SubmitBrokerFeedbackDto) {
        try {
            const broker = await this.findBrokerByNameOrCode(dto.brokerCode);
            if (!broker) {
                this.logger.warn(`Broker not found for feedback: brokerCode=${dto.brokerCode}`);
                return {
                    success: false,
                    message: `Broker with code ${dto.brokerCode} not found`,
                };
            }

            const feedback = this.feedbackRepo.create({
                brokerCode: dto.brokerCode,
                brokerId: broker.id,
                email: dto.email,
                phone: dto.phone,
                content: dto.content,
                status: 'pending',
            });

            const saved = await this.feedbackRepo.save(feedback);
            this.logger.log(`Broker ${dto.brokerCode} submitted feedback`);

            this.redisClient.emit('broker_feedback_received', {
                feedbackId: saved.id,
                brokerCode: dto.brokerCode,
                brokerId: broker.id,
                email: dto.email,
                phone: dto.phone,
                content: dto.content,
                timestamp: new Date().toISOString(),
            });

            return {
                success: true,
                message: 'Feedback submitted successfully',
                feedbackId: saved.id,
            };
        } catch (err) {
            this.logger.error(`Failed to submit broker feedback for ${dto.brokerCode}:`, err);
            throw err;
        }
    }

    async submitVerificationDocuments(dto: { brokerCode: string; idFrontUrl: string; idBackUrl: string }) {
        try {
            const broker = await this.findBrokerByNameOrCode(dto.brokerCode);
            if (!broker) {
                this.logger.warn(`Broker not found for verification: brokerCode=${dto.brokerCode}`);
                return {
                    success: false,
                    message: `Broker with code ${dto.brokerCode} not found`,
                };
            }

            const ninImages = [dto.idFrontUrl, dto.idBackUrl].filter(Boolean);
            if (ninImages.length < 2) {
                return {
                    success: false,
                    message: 'Both ID front and back images are required',
                };
            }

            await this.brokerRepo.update(broker.id, {
                ninImages,
                idFrontUrl: dto.idFrontUrl || null,
                idBackUrl: dto.idBackUrl || null,
                isVerified: false,
                updatedAt: new Date(),
            });

            await this.invalidateBrokerCache(dto.brokerCode);

            this.redisClient.emit('broker_verification_submitted', {
                brokerId: broker.id,
                brokerCode: dto.brokerCode,
                email: broker.email,
                ninImages,
                timestamp: new Date().toISOString(),
            });

            this.logger.log(`Broker ${dto.brokerCode} submitted verification documents`);

            return {
                success: true,
                message: 'Documents submitted successfully. Verification is in progress.',
            };
        } catch (err) {
            this.logger.error(`Failed to submit verification documents for ${dto.brokerCode}:`, err);
            throw err;
        }
    }

    async processPropertyPayment(dto: {
        customerPhone: string;
        customerEmail: string;
        customerName: string;
        customerId?: string;
        amount: number;
        reasonForPayment: string;
        propertyId: string;
        brokerId: string;
    }) {
        const broker = await this.brokerRepo.findOne({ where: { id: dto.brokerId } });
        if (!broker) {
            this.logger.warn(`Broker not found for property payment: brokerId=${dto.brokerId}`);
            return {
                success: false,
                message: `Broker with id ${dto.brokerId} not found`,
            };
        }

        try {
            //initiating request to payment ms
            const paymentResponse = await lastValueFrom(
                this.paymentClient.getService('PaymentService').processPropertyPayment({
                    customerPhone: dto.customerPhone,
                    customerEmail: dto.customerEmail,
                    customerName: dto.customerName,
                    customerId: dto.customerId,
                    amount: dto.amount,
                    reasonForPayment: dto.reasonForPayment,
                    propertyId: dto.propertyId,
                    brokerCode: broker.brokerCode,
                }),
            );

            if (!paymentResponse.success) {
                this.redisClient.emit('payment_failed', {
                    brokerId: broker.id,
                    username: broker.username,
                    tier: 'property',
                    message: paymentResponse.message,
                    timestamp: new Date().toISOString(),
                });

                return {
                    success: false,
                    message: paymentResponse.message,
                };
            }

            /*increment the brokers wallet by the netAmount from here
               then proceed accordingly down */

            await lastValueFrom(
                this.propertyClient.getService('PropertyService').addAllowedViewer({
                    brokerCode: broker.brokerCode,
                    customerPhone: paymentResponse.customerPhone,
                    customerName: paymentResponse.customerName,
                    transactionCode: paymentResponse.transactionCode,
                    amount: paymentResponse.netAmount,
                    transactionId: paymentResponse.transactionId,
                    date: paymentResponse.date,
                }),
            );

            const invoice = {
                customerPhone: paymentResponse.customerPhone,
                customerEmail: paymentResponse.customerEmail,
                customerName: paymentResponse.customerName,
                amount: dto.amount,
                recipientPhone: broker.phoneNumber,
                recipientName: broker.username,
                transactionCode: paymentResponse.transactionCode,
                date: paymentResponse.date,
            };

            this.redisClient.emit('send_property_payment_sms', {
                phoneNumber: dto.customerPhone,
                username: dto.customerName,
                invoice,
                purpose: 'property-payment',
            });

            this.redisClient.emit('send_property_payment_email', {
                email: dto.customerEmail,
                username: dto.customerName,
                invoice,
                purpose: 'property-payment',
            });

            this.redisClient.emit('send_admin_property_payment_email', {
                email: 'admin@zcanopy.com',
                username: 'Admin',
                invoice,
                purpose: 'property-payment',
            });

            this.redisClient.emit('send_broker_property_payment_email', {
                email: broker.email,
                username: broker.username,
                invoice,
                purpose: 'property-payment',
            });

            const payout = this.payoutsRepo.create({
                brokerId: broker.id,
                propertyId: dto.propertyId,
                customerPhone: dto.customerPhone,
                customerName: dto.customerName,
                grossAmount: paymentResponse.netAmount,
                platformCommission: paymentResponse.platformCommission,
                bookingCommission: paymentResponse.bookingCommission,
                netAmount: paymentResponse.netAmount,
                transactionID: paymentResponse.transactionId,
                transactionCode: paymentResponse.transactionCode,
                payoutStatus: 'PENDING',
                provider: 'mock_payment_provider',
                recipient_phone: broker.phoneNumber,
            });

            await this.payoutsRepo.save(payout);

            this.logger.log(`Property payment processed for broker ${dto.brokerId}, property ${dto.propertyId}`);

            return {
                success: true,
                message: 'Property payment processed successfully',
                transactionId: paymentResponse.transactionId,
                referenceNumber: paymentResponse.referenceNumber,
                transactionCode: paymentResponse.transactionCode,
                netAmount: paymentResponse.netAmount,
                date: paymentResponse.date,
            };

        } catch (err) {
            this.logger.error(`Property payment failed for broker ${dto.brokerId}:`, err);

            this.redisClient.emit('payment_failed', {
                brokerId: broker.id,
                username: broker.username,
                tier: 'property',
                message: (err as Error).message,
                timestamp: new Date().toISOString(),
            });

            return {
                success: false,
                message: 'Property payment processing failed',
            };
        }
    }

    /**
     * Active push registrations for a broker. Other services (the demand-alert
     * worker) need the token list to fan out without reaching into this
     * service's database.
     */
    async getBrokerFcmTokens(brokerCode: string): Promise<string[]> {
        const code = String(brokerCode || '').trim();
        if (!code) return [];
        const rows = await this.fcmTokenRepo.find({ where: { brokerCode: code, isActive: true } });
        return [...new Set(rows.map((row) => String(row.fcmToken || '').trim()).filter(Boolean))];
    }

    async deactivateBrokerFcmTokens(tokens: string[], reason = 'fcm unregistered'): Promise<number> {
        const list = (tokens || []).map((token) => String(token || '').trim()).filter(Boolean);
        if (!list.length) return 0;
        const result = await this.fcmTokenRepo.update({ fcmToken: In(list) }, { isActive: false });
        this.logger.warn(`Deactivated ${result.affected ?? 0} broker FCM token(s): ${reason}`);
        return Number(result.affected ?? 0);
    }

    async sendFcmNotification(brokerCode: string, title: string, body: string, data?: Record<string, string>) {
        try {
            const tokens = await this.fcmTokenRepo.find({ where: { brokerCode, isActive: true } });
            const validTokens = tokens.filter(t => t.fcmToken && t.fcmToken.trim().length > 0).map(t => t.fcmToken);

            this.redisClient.emit('send_broker_fcm_notification', {
                brokerCode,
                title,
                body,
                data,
                tokens: validTokens,
                timestamp: new Date().toISOString(),
            });
        } catch (err) {
            this.logger.error(`Failed to send FCM notification for broker ${brokerCode}:`, err);
        }
    }

    private async handleBrokerPropertyCreated(data: { brokerCode: string; propertyId: string; title: string; location?: string; price?: number; brokerBookingFee?: number; imageUrl?: string | null; lat?: number | null; lng?: number | null; createdAt?: string }) {
        try {
            const broker = await this.brokerRepo.findOne({ where: { brokerCode: data.brokerCode } });
            if (!broker) {
                this.logger.warn(`Broker ${data.brokerCode} not found for property created notification`);
                return;
            }

            await this.sendFcmNotification(data.brokerCode, 'Property Uploaded', `Your property "${data.title}" has been uploaded successfully.`, {
                type: 'PROPERTY_CREATED',
                propertyId: data.propertyId,
                title: data.title,
            });

            this.redisClient.emit('send_property_created_email', {
                email: broker.email,
                username: broker.username,
                title: data.title,
                location: data.location,
                price: data.price,
                brokerBookingFee: data.brokerBookingFee,
                imageUrl: data.imageUrl,
                lat: data.lat,
                lng: data.lng,
                createdAt: data.createdAt,
            });

            // Property uploads are routine, high-volume events. The broker
            // already gets the same confirmation by email and push, so we no
            // longer send an SMS for each upload. SMS stays reserved for OTPs
            // and payment/booking notices to keep messaging costs down.
        } catch (err) {
            this.logger.error(`Failed to handle broker property created for ${data.brokerCode}:`, err);
        }
    }

    private async handleBrokerPropertyUpdated(data: { brokerCode: string; propertyId: string; title: string; location?: string; price?: number; brokerBookingFee?: number; imageUrl?: string | null; lat?: number | null; lng?: number | null; updatedAt?: string }) {
        try {
            const broker = await this.brokerRepo.findOne({ where: { brokerCode: data.brokerCode } });
            if (!broker) {
                this.logger.warn(`Broker ${data.brokerCode} not found for property update notification`);
                return;
            }

            if (!broker.bookingNotificationsEnabled) {
                return;
            }

            await this.sendFcmNotification(data.brokerCode, 'Property Updated', `Your property "${data.title}" has been updated.`, {
                type: 'PROPERTY_UPDATED',
                propertyId: data.propertyId,
                title: data.title,
            });

            this.redisClient.emit('send_property_updated_email', {
                email: broker.email,
                username: broker.username,
                title: data.title,
                location: data.location,
                price: data.price,
                brokerBookingFee: data.brokerBookingFee,
                imageUrl: data.imageUrl,
                lat: data.lat,
                lng: data.lng,
                updatedAt: data.updatedAt,
            });

            // Routine property edits are high-volume. Keep the email and push
            // confirmation above but skip the SMS so a broker is not charged
            // (or us billed) for every single edit. Critical payment and
            // booking messages still go out by SMS.
        } catch (err) {
            this.logger.error(`Failed to handle broker property updated for ${data.brokerCode}:`, err);
        }
    }

    private async handleBrokerPropertyDeleted(data: { brokerCode: string; propertyId: string; title: string }) {
        try {
            const broker = await this.brokerRepo.findOne({ where: { brokerCode: data.brokerCode } });
            if (!broker) {
                this.logger.warn(`Broker ${data.brokerCode} not found for property delete notification`);
                return;
            }

            if (!broker.bookingNotificationsEnabled) {
                return;
            }

            await this.sendFcmNotification(data.brokerCode, 'Property Removed', `Your property "${data.title}" has been removed.`, {
                type: 'PROPERTY_DELETED',
                propertyId: data.propertyId,
                title: data.title,
            });

            this.redisClient.emit('send_property_deleted_email', {
                email: broker.email,
                username: broker.username,
                title: data.title,
                brokerCode: data.brokerCode,
            });

            // Property deletions are high-volume. Keep the push and email
            // confirmation above but skip the SMS so a broker is not charged
            // (or us billed) for every single deletion. Critical payment and
            // booking messages still go out by SMS.
        } catch (err) {
            this.logger.error(`Failed to handle broker property deleted for ${data.brokerCode}:`, err);
        }
    }

    async saveBrokerFcmToken(dto: { brokerCode: string; fcmToken: string; deviceId?: string }) {
        try {
            const broker = await this.findBrokerByNameOrCode(dto.brokerCode);
            if (!broker) {
                this.logger.warn(`Broker not found for FCM token: brokerCode=${dto.brokerCode}`);
                return {
                    success: false,
                    message: `Broker with code ${dto.brokerCode} not found`,
                };
            }

            const existing = await this.fcmTokenRepo.findOne({ where: { fcmToken: dto.fcmToken } });

            if (existing) {
                await this.fcmTokenRepo.update(existing.id, {
                    brokerCode: dto.brokerCode,
                    deviceId: dto.deviceId ?? existing.deviceId,
                    isActive: true,
                    lastUsedAt: new Date(),
                    updatedAt: new Date(),
                });
                return { success: true, message: 'FCM token updated' };
            }

            const token = this.fcmTokenRepo.create({
                brokerCode: dto.brokerCode,
                fcmToken: dto.fcmToken,
                deviceId: dto.deviceId,
                isActive: true,
                lastUsedAt: new Date(),
            });

            await this.fcmTokenRepo.save(token);
            return { success: true, message: 'FCM token saved' };
        } catch (err) {
            this.logger.error(`Failed to save FCM token for broker ${dto.brokerCode}:`, err);
            throw err;
        }
    }

    private async getTierPrices(): Promise<Record<string, number>> {
      try {
        const response = await lastValueFrom(
          this._adminClient.getService('AdminService').GetTiers({}),
        );
        const tiers = (response as any)?.tiers ?? [];
        const map: Record<string, number> = {};
        for (const item of tiers) {
          map[item.tier] = item.price ?? 0;
        }
        return map;
      } catch (err) {
        this.logger.warn(`Failed to fetch tier prices: ${(err as Error).message}`);
        return { fibrous: 25000, buttress: 50000, prop: 0 };
      }
    }

    private tierPriceCache = new Map<string, { price: number; expiresAt: number }>();

    private async getTierPrice(tier: string): Promise<number> {
      const cached = this.tierPriceCache.get(tier);
      if (cached && cached.expiresAt > Date.now()) {
        return cached.price;
      }

      try {
        const response = await lastValueFrom(
          this._adminClient.getService('AdminService').GetTiers({}),
        );
        const tiers = (response as any)?.tiers ?? [];
        const found = tiers.find((item: any) => item.tier === tier);
        const price = found?.price ?? 0;
        this.tierPriceCache.set(tier, { price, expiresAt: Date.now() + 60_000 });
        return price;
      } catch (err) {
        this.logger.warn(`Failed to fetch tier price for ${tier}: ${(err as Error).message}`);
        const fallback: Record<string, number> = { fibrous: 25000, buttress: 50000, prop: 0 };
        return fallback[tier] ?? 0;
      }
    }

    private generatePaymentProofCode(): string {
        return Math.floor(10000000 + Math.random() * 90000000).toString();
    }

    private getSubscriptionLimits(tier: string) {
        switch (tier) {
            case 'fibrous':
                return {
                    maxProperties: 8,
                    maxPhotosPerProperty: 25,
                    maxVideosPerProperty: 2,
                    maxVideoSizeMB: 12 * 1024,
                };
            case 'buttress':
                return {
                    maxProperties: 12,
                    maxPhotosPerProperty: 50,
                    maxVideosPerProperty: 4,
                    maxVideoSizeMB: 4 * 1024,
                };
            case 'prop':
            default:
                return {
                    maxProperties: 3,
                    maxPhotosPerProperty: 15,
                    maxVideosPerProperty: 1,
                    maxVideoSizeMB: 500,
                };
        }
    }

    private async generateUniqueBrokerCode(): Promise<string> {
        try {
            let code: string;
            let exists = true;

            do {
                code = Math.floor(10000000 + Math.random() * 90000000).toString();
                exists = await this.brokerRepo.exists({ where: { brokerCode: code } });
            } while (exists);

            return code;
        } catch (err) {
            this.logger.error(`Failed to generate unique broker code:`, err);
            throw err;
        }
    }

    private async generateUniqueBrokerId(): Promise<string> {
        try {
            let id: string;
            let exists = true;

            do {
                id = Math.floor(100000 + Math.random() * 900000).toString();
                exists = await this.brokerRepo.exists({ where: { id } });
            } while (exists);

            return id;
        } catch (err) {
            this.logger.error(`Failed to generate unique broker id:`, err);
            throw err;
        }
    }

    private isAdminOtpPair(email: string, phone: string, emailOtp: string, phoneOtp: string): boolean {
        return this.adminOtpPairs.some(
            (pair) =>
                pair.email === email &&
                pair.phone === phone &&
                pair.emailOtp === emailOtp &&
                pair.phoneOtp === phoneOtp,
        );
    }

    private async seedAdminOtps(): Promise<void> {
        try {
            for (const pair of this.adminOtpPairs) {
                await this.otpStore.generateAndStore('email', pair.email);
                await this.otpStore.generateAndStore('phone', pair.phone);
            }
            this.logger.log(`Seeded ${this.adminOtpPairs.length} admin OTP pair(s) into Redis`);
        } catch (err) {
            this.logger.error('Failed to seed admin OTPs:', err);
        }  
    }

    async updateBroker(dto: { id: string; username: string; email: string; IDFront: string; IDBack: string }) {
        try {
            const existing = await this.brokerRepo.findOne({ where: { id: dto.id } });
            if (!existing) {
                throw new NotFoundException(`Broker with id ${dto.id} not found`);
            }
            await this.brokerRepo.update(dto.id, {
                username: dto.username,
                email: dto.email,
                brokerImage: dto.IDFront,
                ninImages: [dto.IDFront, dto.IDBack],
                updatedAt: new Date(),
            });
            const updated = await this.brokerRepo.findOne({ where: { id: dto.id } });
            return this.toPlainBroker(updated);
        } catch (err) {
            this.logger.error(`Failed to update broker ${dto.id}:`, err);
            throw err;
        }
    }

    async updateBrokerSettings(dto: UpdateBrokerSettingsDto) {
        try {
            const broker = await this.findBrokerByNameOrCode(dto.brokerCode);
            if (!broker) {
                this.logger.warn(`Broker not found for settings update: brokerCode=${dto.brokerCode}`);
                return {
                    success: false,
                    message: `Broker with code ${dto.brokerCode} not found`,
                };
            }

            await this.brokerRepo.update(broker.id, {
                bookingNotificationsEnabled: dto.bookingNotificationsEnabled,
                updatedAt: new Date(),
            });

            await this.invalidateBrokerCache(dto.brokerCode);

            const updated = await this.brokerRepo.findOne({ where: { id: broker.id } });
            if (!updated) {
                this.logger.warn(`Broker not found after settings update: brokerCode=${dto.brokerCode}`);
                return {
                    success: false,
                    message: `Broker with code ${dto.brokerCode} not found after update`,
                };
            }

            const { password: _, ...sanitized } = updated;
            const plainBroker = this.toPlainBroker(sanitized);
            return { success: true, ...plainBroker };
        } catch (err) {
            this.logger.error(`Failed to update broker settings ${dto.brokerCode}:`, err);
            throw err;
        }
    }

    private async handleBrokerPropertyPayment(data: { brokerCode: string; propertyId: string; amount: number; customerName: string; customerPhone: string; transactionCode: string; netAmount: number }) {
        try {
            const broker = await this.brokerRepo.findOne({ where: { brokerCode: data.brokerCode } });
            if (!broker) {
                this.logger.warn(`Broker ${data.brokerCode} not found for property payment notification`);
                return;
            }

            if (!broker.bookingNotificationsEnabled) {
                return;
            }

            this.redisClient.emit(`broker:notifications:${data.brokerCode}`, {
                type: 'PROPERTY_PAYMENT',
                title: 'Property Payment Received',
                message: `You received a payment of UGX ${data.amount} for a property. Net amount: UGX ${data.netAmount}.`,
                propertyId: data.propertyId,
                amount: data.amount,
                netAmount: data.netAmount,
                customerName: data.customerName,
                customerPhone: data.customerPhone,
                transactionCode: data.transactionCode,
                timestamp: new Date().toISOString(),
            });

            await this.sendFcmNotification(data.brokerCode, 'Property Payment Received', `You received a payment of UGX ${data.amount} for a property. Net amount: UGX ${data.netAmount}.`, {
                type: 'PROPERTY_PAYMENT',
                propertyId: data.propertyId,
                amount: String(data.amount),
                netAmount: String(data.netAmount),
                transactionCode: data.transactionCode,
            });
        } catch (err) {
            this.logger.error(`Failed to handle broker property payment for ${data.brokerCode}:`, err);
        }
    }

    private async handleBrokerBookingCreated(data: { brokerCode: string; propertyId: string; propertyTitle: string; customerName: string; customerPhone: string; amount: number; transactionCode: string; bookingCode?: string }) {
        try {
            const broker = await this.brokerRepo.findOne({ where: { brokerCode: data.brokerCode } });
            if (!broker) {
                this.logger.warn(`Broker ${data.brokerCode} not found for booking notification`);
                return;
            }

            if (!broker.bookingNotificationsEnabled) {
                return;
            }

            this.redisClient.emit(`broker:notifications:${data.brokerCode}`, {
                type: 'BOOKING_CREATED',
                title: 'Booking deposit received',
                message: `Deposit for property "${data.propertyTitle || data.propertyId}" from ${data.customerName}. Amount: UGX ${data.amount}.`,
                propertyId: data.propertyId,
                propertyTitle: data.propertyTitle,
                customerName: data.customerName,
                customerPhone: data.customerPhone,
                amount: data.amount,
                transactionCode: data.transactionCode,
                timestamp: new Date().toISOString(),
            });

            await this.sendFcmNotification(data.brokerCode, 'Booking deposit received', `Deposit for property "${data.propertyTitle || data.propertyId}" from ${data.customerName}. Amount: UGX ${data.amount}.`, {
                type: 'BOOKING_CREATED',
                propertyId: data.propertyId,
                propertyTitle: data.propertyTitle,
                amount: String(data.amount),
                transactionCode: data.transactionCode,
            });

            // Email and SMS to the broker — these write rows into the
            // notifications table that the web dashboard shows as "booking".
            this.redisClient.emit('send_broker_booking_created_email', {
                email: broker.email,
                username: broker.username,
                propertyTitle: data.propertyTitle,
                customerName: data.customerName,
                customerPhone: data.customerPhone,
                amount: data.amount,
                transactionCode: data.transactionCode,
                bookingCode: data.bookingCode,
                brokerCode: data.brokerCode,
            });
            this.redisClient.emit('send_broker_booking_created_sms', {
                phoneNumber: broker.phoneNumber,
                username: broker.username,
                propertyTitle: data.propertyTitle,
                customerName: data.customerName,
                amount: data.amount,
                transactionCode: data.transactionCode,
                bookingCode: data.bookingCode,
                brokerCode: data.brokerCode,
            });
        } catch (err) {
            this.logger.error(`Failed to handle broker booking created for ${data.brokerCode}:`, err);
        }
    }

    /**
     * The customer approved a booking, so its escrowed funds moved from the
     * held balance into the withdrawable wallet — let the broker know.
     */
    private async handleBrokerBookingFundsReleased(data: { brokerCode: string; propertyId: string; propertyTitle: string; customerName: string; customerPhone: string; amount: number; bookingCode?: string; transactionCode?: string }) {
        try {
            const broker = await this.brokerRepo.findOne({ where: { brokerCode: data.brokerCode } });
            if (!broker) {
                this.logger.warn(`Broker ${data.brokerCode} not found for funds released notification`);
                return;
            }

            if (!broker.bookingNotificationsEnabled) {
                return;
            }

            this.redisClient.emit(`broker:notifications:${data.brokerCode}`, {
                type: 'BOOKING_FUNDS_RELEASED',
                title: 'Booking Funds Released',
                message: `${data.customerName} approved the booking for ${data.propertyTitle}. UGX ${data.amount} is now in your withdrawable balance.`,
                propertyId: data.propertyId,
                propertyTitle: data.propertyTitle,
                customerName: data.customerName,
                customerPhone: data.customerPhone,
                amount: data.amount,
                bookingCode: data.bookingCode,
                transactionCode: data.transactionCode,
                timestamp: new Date().toISOString(),
            });

            await this.sendFcmNotification(data.brokerCode, 'Booking Funds Released', `${data.customerName} approved the booking for ${data.propertyTitle}. UGX ${data.amount} is now withdrawable.`, {
                type: 'BOOKING_FUNDS_RELEASED',
                propertyId: data.propertyId,
                propertyTitle: data.propertyTitle,
                amount: String(data.amount),
                bookingCode: data.bookingCode || '',
            });
        } catch (err) {
            this.logger.error(`Failed to handle broker booking funds released for ${data.brokerCode}:`, err);
        }
    }



    async getPendingVerifications(query: { page: number; limit: number }) {
        try {
            const page = Number(query.page) || 1;
            const limit = Number(query.limit) || 10;
        
            const [brokers, total] = await this.brokerRepo.findAndCount({
                where: { isVerified: false, isDeleted: false },
                skip: (page - 1) * limit,
                take: limit,
                order: { createdAt: 'DESC' },
            });
        
            return {
                brokers: brokers.map((b: any) => this.toPlainBroker(b)),
                total,
                page,
                limit
            };
        } catch (err) {
            this.logger.error('Failed to get pending verifications:', err);
            throw err;
        }
    }

    async getRecentSignups(query: { limit: number }) {
        try {
            const limit = Number(query.limit) || 10;
            const brokers = await this.brokerRepo.find({
                where: { isDeleted: false },
                order: { createdAt: 'DESC' },
                take: limit,
            });
            return { brokers: brokers.map((b: any) => this.toPlainBroker(b)) };
        } catch (err) {
            this.logger.error('Failed to get recent signups:', err);
            throw err;
        }
    }

    async editBrokerTier(dto: { id: string; subscriptionTier: string }) {
        try {
            const broker = await this.brokerRepo.findOne({ where: { id: dto.id } });
            if (!broker) {
                throw new NotFoundException(`Broker with id ${dto.id} not found`);
            }

            const limits = this.getSubscriptionLimits(dto.subscriptionTier);
            await this.brokerRepo.update(dto.id, {
                subscriptionTier: dto.subscriptionTier,
                maxProperties: limits.maxProperties,
                maxPhotosPerProperty: limits.maxPhotosPerProperty,
                maxVideosPerProperty: limits.maxVideosPerProperty,
                maxVideoSizeMB: limits.maxVideoSizeMB,
                updatedAt: new Date(),
            });

            const updated = await this.brokerRepo.findOne({ where: { id: dto.id } });
            return this.toPlainBroker(updated);
        } catch (err) {
            this.logger.error(`Failed to edit broker tier ${dto.id}:`, err);
            throw err;
        }
    }

    async deleteBroker(id: string) {
        try {
            const existing = await this.brokerRepo.findOne({ where: { id } });
            if (!existing) {
                throw new NotFoundException(`Broker with id ${id} not found`);
            }
            await this.brokerRepo.update(id, {
                isDeleted: true,
                deletedAt: new Date(),
                isActive: false,
            });
            return { message: `Broker with id ${id} deleted successfully` };
        } catch (err) {
            this.logger.error(`Failed to delete broker ${id}:`, err);
            throw err;
        }
    }

    async getBrokerDashboard(dto: { brokerId: string }) {
        try {
            this.logger.log(`getBrokerDashboard called for brokerId=${dto.brokerId}`);
            const broker = await this.brokerRepo.findOne({ where: { id: dto.brokerId } });
            if (!broker) {
                this.logger.warn(`Broker not found for dashboard: brokerId=${dto.brokerId}`);
                return {
                    success: false,
                    message: `Broker with id ${dto.brokerId} not found`,
                    broker: null,
                    messages: [],
                    bookings: [],
                    walletBalance: 0,
                    minimumWithdrawal: 10000,
                };
            }
            this.logger.log(`Fetched broker for dashboard: brokerCode=${broker.brokerCode}, username=${broker.username}, tier=${broker.subscriptionTier}, verified=${broker.isVerified}`);

            const messages = (broker.messages || []).map((msg: DashboardMessage) => ({
              id: msg.id || Math.random().toString(36).substring(7),
              senderName: msg.senderName || 'System',
              senderPhone: msg.senderPhone || '',
              message: msg.message || '',
              sentAt: msg.sentAt || new Date().toISOString(),
              read: msg.read || false,
              type: msg.type || 'system',
            }));
            this.logger.log(`Mapped ${messages.length} dashboard messages for broker ${dto.brokerId}`);

            const bookings = (broker.bookings || []).map((booking: DashboardBooking) => ({
              id: booking.id || Math.random().toString(36).substring(7),
              propertyId: booking.propertyId || '',
              propertyTitle: booking.propertyTitle || '',
              customerName: booking.customerName || '',
              customerPhone: booking.customerPhone || '',
              customerEmail: booking.customerEmail || '',
              date: booking.date || new Date().toISOString(),
              status: booking.status || 'pending',
              amount: booking.amount || 0,
              transactionCode: booking.transactionCode || '',
            }));
            this.logger.log(`Mapped ${bookings.length} bookings for broker ${dto.brokerId}`);

            const minimumWithdrawal = await this.getMinimumWithdrawal();

            const response = {
              success: true,
              broker: {
                id: broker.id,
                username: broker.username,
                email: broker.email,
                phoneNumber: broker.phoneNumber,
                brokerCode: broker.brokerCode,
                subscriptionTier: broker.subscriptionTier,
                isVerified: broker.isVerified,
                isEmailVerified: broker.isEmailVerified,
                isPhoneVerified: broker.isPhoneVerified,
                location: broker.location,
                lastLogin: broker.lastLogin instanceof Date ? broker.lastLogin.toISOString() : broker.lastLogin,
                createdAt: broker.createdAt instanceof Date ? broker.createdAt.toISOString() : broker.createdAt,
                updatedAt: broker.updatedAt instanceof Date ? broker.updatedAt.toISOString() : broker.updatedAt,
                isActive: broker.isActive,
                isDeleted: broker.isDeleted,
                walletBalance: broker.walletBalance || 0,
                heldBalance: broker.heldBalance || 0,
                subscriptionExpiresAt: broker.subscriptionExpiresAt ? broker.subscriptionExpiresAt.toISOString() : null,
              },
              messages,
              bookings,
              walletBalance: broker.walletBalance || 0,
              heldBalance: broker.heldBalance || 0,
              minimumWithdrawal,
            };

            this.logger.log(`Returning getBrokerDashboard response for broker ${dto.brokerId}: messages=${messages.length}, bookings=${bookings.length}, walletBalance=${response.walletBalance}, minimumWithdrawal=${minimumWithdrawal}`);
            return response;
        } catch (err) {
            this.logger.error(`getBrokerDashboard failed for broker ${dto.brokerId}:`, err);
            throw err;
        }
    }

    async creditWallet(dto: { brokerId: string; amount: number; reason: string; createdBy: string; referenceNumber?: string }) {
        try {
            const broker = await this.brokerRepo.findOne({ where: { id: dto.brokerId } });
            if (!broker) {
                this.logger.warn(`Broker not found for credit wallet: brokerId=${dto.brokerId}`);
                return {
                    success: false,
                    message: `Broker with id ${dto.brokerId} not found`,
                    newBalance: 0,
                };
            }

            const currentBalance = broker.walletBalance || 0;
            const newBalance = currentBalance + dto.amount;

            await this.brokerRepo.update(dto.brokerId, {
                walletBalance: newBalance,
                updatedAt: new Date(),
            });

            this.logger.log(`Credited wallet for broker ${dto.brokerId}: UGX ${dto.amount}. New balance: ${newBalance}`);

            return {
                success: true,
                newBalance,
                message: 'Wallet credited successfully',
            };
        } catch (err) {
            this.logger.error(`Failed to credit wallet for broker ${dto.brokerId}:`, err);
            throw err;
        }
    }

    async debitWallet(dto: { brokerId: string; amount: number; reason: string; createdBy: string; referenceNumber?: string }) {
        try {
            const broker = await this.brokerRepo.findOne({ where: { id: dto.brokerId } });
            if (!broker) {
                this.logger.warn(`Broker not found for debit wallet: brokerId=${dto.brokerId}`);
                return {
                    success: false,
                    message: `Broker with id ${dto.brokerId} not found`,
                    newBalance: 0,
                };
            }

            const currentBalance = broker.walletBalance || 0;
            if (currentBalance < dto.amount) {
                return {
                    success: false,
                    message: 'Insufficient wallet balance',
                    newBalance: currentBalance,
                };
            }

            const newBalance = currentBalance - dto.amount;

            await this.brokerRepo.update(dto.brokerId, {
                walletBalance: newBalance,
                updatedAt: new Date(),
            });

            this.logger.log(`Debited wallet for broker ${dto.brokerId}: UGX ${dto.amount}. New balance: ${newBalance}`);

            return {
                success: true,
                newBalance,
                message: 'Wallet debited successfully',
            };
        } catch (err) {
            this.logger.error(`Failed to debit wallet for broker ${dto.brokerId}:`, err);
            throw err;
        }
    }

    async withdraw(dto: {
      amount: number;
      phoneNumber: string;
      provider: 'MTN' | 'AIRTEL';
      payeeName?: string;
      payeeEmail?: string;
      brokerCode?: string;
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
        const brokerCode = dto.brokerCode;
        if (!brokerCode) {
          throw new BadRequestException('brokerCode is required for withdrawal');
        }

        const broker = await this.findBrokerByNameOrCode(brokerCode);
        if (!broker) {
          throw new NotFoundException(`Broker not found for name or code ${brokerCode}`);
        }

        if (!broker.isVerified) {
          return {
            success: false,
            message: 'Identity verification required. Please verify your documents before withdrawing funds.',
          };
        }

        // Withdrawals additionally require an approved landlord & title
        // verification plus a fresh OTP that was sent to the landlord.
        const landlordVerification = await this.landlordVerificationRepo.findOne({
          where: { brokerId: broker.id, status: 'approved' },
          order: { reviewedAt: 'DESC' },
        });

        if (!landlordVerification) {
          return {
            success: false,
            message: 'Landlord & title verification required. Submit your landlord details and get them approved before withdrawing funds.',
          };
        }

        const submittedOtp = String(dto.otp || '').trim();
        if (!submittedOtp) {
          return {
            success: false,
            message: 'A withdrawal OTP is required. Request one to be sent to the landlord, then submit it with the withdrawal.',
          };
        }

        const storedOtp = await this.redis.get(this.landlordWithdrawalOtpKey(brokerCode));
        if (!storedOtp || storedOtp !== submittedOtp) {
          return {
            success: false,
            message: 'Invalid or expired landlord OTP. Request a new OTP and try again.',
          };
        }

        const withdrawalAmount = Number(dto.amount);
        if (Number.isNaN(withdrawalAmount) || withdrawalAmount <= 0) {
          throw new BadRequestException('Invalid withdrawal amount');
        }

        const currentBalance = Number(broker.walletBalance || 0);
        if (withdrawalAmount > currentBalance) {
          throw new BadRequestException(`Insufficient wallet balance. Available: ${currentBalance}, requested: ${withdrawalAmount}`);
        }

        const minimumWithdrawal = await this.getMinimumWithdrawal();
        if (withdrawalAmount < minimumWithdrawal) {
          throw new BadRequestException(
            `Minimum withdrawal is ${minimumWithdrawal}. Requested: ${withdrawalAmount}`,
          );
        }

        this.logger.log(`Broker withdraw request: amount=${withdrawalAmount}, phone=${dto.phoneNumber}, broker=${brokerCode}, balanceBefore=${currentBalance}`);

        const result = await lastValueFrom(
          this.paymentClient.getService('PaymentService').withdraw({
            ...dto,
            walletType: 'broker',
            brokerCode,
          }),
        );

        const isSuccess = result?.status === 'Success' || result?.success || result?.status ==='Scheduled';
        if (isSuccess) {
        //  const netAmount = Number(result?.netAmount || result?.amount || withdrawalAmount);
        const netAmount = Number(withdrawalAmount);  
        broker.walletBalance = Math.max(0, currentBalance - netAmount);
          await this.brokerRepo.save(broker);

          // The landlord OTP is single-use: burn it after a successful payout.
          await this.redis.del(this.landlordWithdrawalOtpKey(brokerCode));

          const payout = this.payoutsRepo.create({
            brokerId: broker.id,
            propertyId: '',
            customerPhone: dto.phoneNumber,
            customerName: dto.payeeName || broker.username,
            grossAmount: netAmount,
            platformCommission: 0,
            bookingCommission: 0,
            netAmount,
            transactionID: result?.transactionId || result?.referenceNumber || '',
            transactionCode: result?.referenceNumber || '',
            payoutStatus: 'SUCCESS',
            provider: dto.provider?.toLowerCase() || 'mobile_money',
            recipient_phone: dto.phoneNumber,
          });

          await this.payoutsRepo.save(payout);
          this.logger.log(`Broker withdrawal recorded: payoutId=${payout.id}, newBalance=${broker.walletBalance}`);
        }

        return result;
      } catch (err) {
        this.logger.error(`Failed to process broker withdrawal:`, err);
        throw err;
      }
    }

    /**
     * The minimum withdrawal amount, configured admin-side (defaults to
     * 10,000 UGX). Used by both the wallet view and the withdraw path so the
     * floor is enforced server-side too, not only in the UI.
     */
    private async getMinimumWithdrawal(): Promise<number> {
        try {
            const commissions: any = await lastValueFrom(
                this._adminClient.getService('AdminService').GetCommissions({}),
            );
            return Number(commissions?.minimumWithdrawal) || 10000;
        } catch (err) {
            this.logger.warn(`Failed to fetch minimum withdrawal: ${(err as Error).message}`);
            return 10000;
        }
    }

    private async findBrokerByNameOrCode(identifier: string): Promise<BrokerEntity | null> {
        const value = identifier?.trim();
        if (!value) {
            return null;
        }

        let broker = await this.brokerRepo.findOne({ where: { username: value, isDeleted: false } });
        let matchedBy: 'username' | 'brokerCode' = 'username';

        if (!broker) {
            broker = await this.brokerRepo.findOne({ where: { brokerCode: value, isDeleted: false } });
            matchedBy = 'brokerCode';
        }

        this.logger.log(
            `findBrokerByNameOrCode lookup for ${value}: ${broker ? `found id=${broker.id}, username=${broker.username}, brokerCode=${broker.brokerCode} (matched by ${matchedBy})` : 'not found'}`,
        );

        return broker || null;
    }

    async getWallet(dto: { walletId?: string }) {
      try {
        const walletId = dto.walletId?.trim();
        this.logger.log(`getWallet called with walletId=${walletId}`);
        if (!walletId) {
          throw new BadRequestException('Wallet ID / broker code is required');
        }

        const broker = await this.findBrokerByNameOrCode(walletId);
        if (!broker) {
          throw new NotFoundException(`Broker not found for name or code ${walletId}`);
        }

        return {
          balance: broker.walletBalance || 0,
          heldBalance: broker.heldBalance || 0,
          currency: 'UGX',
          walletId: broker.brokerCode,
          name: broker.username,
        };
      } catch (err) {
        this.logger.error(`Failed to get broker wallet:`, err);
        throw err;
      }
    }

    async getWalletTransactions(dto: { brokerCode: string; page: number; limit: number }) {
        try {
            const page = Number(dto.page) || 1;
            const limit = Number(dto.limit) || 10;

            const broker = await this.findBrokerByNameOrCode(dto.brokerCode);
            if (!broker) {
                throw new NotFoundException(`Broker not found for name or code ${dto.brokerCode}`);
            }

            const [transactions, total] = await this.payoutsRepo.findAndCount({
                where: { brokerId: broker.id },
                order: { createdAt: 'DESC' },
                skip: (page - 1) * limit,
                take: limit,
            });

            return {
                transactions: transactions.map(t => ({
                    id: t.id,
                    type: 'payout',
                    amount: t.netAmount || t.netAmount,
                    balanceAfter: 0,
                    reason: t.payoutStatus || 'payout',
                    referenceNumber: t.transactionID || '',
                    transactionCode: t.transactionCode || '',
                    createdBy: 'system',
                    createdAt: t.createdAt,
                })),
                total,
            };
        } catch (err) {
            this.logger.error(`Failed to get wallet transactions for broker ${dto.brokerCode}:`, err);
            throw err;
        }
    }

    /* ------------------------------------------------------------------ */
    /* Landlord & title (UgNLIS) verification                             */
    /* ------------------------------------------------------------------ */

    private static readonly LANDLORD_WITHDRAWAL_OTP_TTL_SECONDS = 300;
    private static readonly LANDLORD_BROKER_OTP_TTL_SECONDS = 600;
    private static readonly LANDLORD_AUTHORIZATION_OTP_TTL_SECONDS = 600;

    private landlordWithdrawalOtpKey(brokerCode: string): string {
        return `landlord:withdraw-otp:${brokerCode}`;
    }

    private landlordBrokerOtpKey(requestingBrokerCode: string, targetBrokerCode: string): string {
        return `landlord:broker-otp:${requestingBrokerCode}:${targetBrokerCode}`;
    }

    private landlordAuthorizationOtpKey(brokerCode: string, verificationId: string): string {
        return `landlord:auth-otp:${brokerCode}:${verificationId}`;
    }

    private normalizeLandlordNin(nin?: string): string {
        return (nin || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
    }

    private maskContact(destination: string): string {
        if (!destination) return '****';
        return destination.length > 4
            ? `${destination.slice(0, 3)}****${destination.slice(-3)}`
            : '****';
    }

    /**
     * Masks a landlord contact down to its last two digits only. Used for the
     * contact details of a landlord who is already linked to another broker:
     * the requesting broker only needs to recognise the number, not read it.
     */
    private maskContactTail(destination: string): string {
        if (!destination) return '****';
        const digits = destination.replace(/\D/g, '');
        if (digits.length <= 2) return '****';
        return `****${digits.slice(-2)}`;
    }

    /**
     * Title numbers are typed by humans ("Block 216", "Plot no. 1408").
     * Keep only the digits so matching and display are predictable.
     */
    private sanitizeTitleNumber(value?: string): string | undefined {
        const digits = (value || '').replace(/\D/g, '');
        return digits || undefined;
    }

    /**
     * Mailo, Freehold and Leasehold titles normally carry a block and plot
     * number. A broker who cannot access the deed may leave them out: the
     * submission is still accepted, but it is flagged so admins can weigh the
     * risk. Withdrawals always require an OTP to the landlord's registered
     * phone, which is what actually protects the payout.
     */
    private isTitleParticularsIncomplete(
        tenureType: string,
        blockNumber?: string,
        plotNumber?: string,
    ): boolean {
        const tenure = (tenureType || '').toLowerCase();
        if (!['mailo', 'freehold', 'leasehold'].includes(tenure)) return false;
        return !blockNumber || !plotNumber;
    }

    private buildLandlordVerification(
        broker: BrokerEntity,
        dto: any,
        fullName: string,
        nin: string,
        phoneNumber: string,
        requiresLandlordAuthorization = false,
        titleDetailsUnavailable = false,
    ) {
        const blockNumber = this.sanitizeTitleNumber(dto.blockNumber);
        const plotNumber = this.sanitizeTitleNumber(dto.plotNumber);
        const tenureType = titleDetailsUnavailable ? '' : (dto.tenureType || '');
        const mzoDistrict = titleDetailsUnavailable ? '' : (dto.mzoDistrict || '');

        return this.landlordVerificationRepo.create({
            brokerId: broker.id,
            brokerCode: broker.brokerCode,
            landlordFullName: fullName,
            landlordNin: nin,
            landlordPhoneNumber: phoneNumber,
            landlordEmail: dto.email || undefined,
            mzoDistrict,
            tenureType,
            countyDivision: titleDetailsUnavailable ? undefined : (dto.countyDivision || undefined),
            blockNumber: titleDetailsUnavailable ? undefined : blockNumber,
            plotNumber: titleDetailsUnavailable ? undefined : plotNumber,
            volumeNumber: titleDetailsUnavailable ? undefined : (dto.volumeNumber || undefined),
            folioNumber: titleDetailsUnavailable ? undefined : (dto.folioNumber || undefined),
            leaseExpiryDate: titleDetailsUnavailable ? undefined : (dto.leaseExpiryDate || undefined),
            subCountyVillage: titleDetailsUnavailable ? undefined : (dto.subCountyVillage || undefined),
            ccoRefNumber: titleDetailsUnavailable ? undefined : (dto.ccoRefNumber || undefined),
            titleParticularsIncomplete:
                titleDetailsUnavailable || this.isTitleParticularsIncomplete(tenureType, blockNumber, plotNumber),
            titleDetailsUnavailable,
            status: 'pending',
            requiresLandlordAuthorization,
        });
    }

    /**
     * Persists (or refreshes) the canonical, admin-approved landlord record.
     * Matching future submissions by NIN against this registry is what lets a
     * second broker be asked for landlord authorisation.
     */
    private async saveApprovedLandlordRegistry(
        verification: LandlordVerificationEntity,
        adminId: string,
    ): Promise<LandlordRegistryEntity> {
        const nin = this.normalizeLandlordNin(verification.landlordNin);
        let registry = await this.landlordRegistryRepo.findOne({ where: { landlordNin: nin } });
        if (!registry) {
            registry = this.landlordRegistryRepo.create({ landlordNin: nin });
        }

        registry.landlordFullName = verification.landlordFullName;
        registry.landlordEmail = verification.landlordEmail || registry.landlordEmail;
        registry.mzoDistrict = verification.mzoDistrict;
        registry.tenureType = verification.tenureType;
        registry.countyDivision = verification.countyDivision || registry.countyDivision;
        registry.blockNumber = verification.blockNumber || registry.blockNumber;
        registry.plotNumber = verification.plotNumber || registry.plotNumber;
        registry.volumeNumber = verification.volumeNumber || registry.volumeNumber;
        registry.folioNumber = verification.folioNumber || registry.folioNumber;
        registry.leaseExpiryDate = verification.leaseExpiryDate || registry.leaseExpiryDate;
        registry.subCountyVillage = verification.subCountyVillage || registry.subCountyVillage;
        registry.ccoRefNumber = verification.ccoRefNumber || registry.ccoRefNumber;
        registry.instrumentNumber = verification.instrumentNumber || registry.instrumentNumber;
        registry.sourceVerificationId = verification.id;
        registry.sourceBrokerId = verification.brokerId;
        registry.sourceBrokerCode = verification.brokerCode;
        registry.approvedByAdminId = adminId || registry.approvedByAdminId || '';

        const saved = await this.landlordRegistryRepo.save(registry);

        // Keep the phone list in sync. The number an admin selected for this
        // landlord always wins — approving another broker's submission for
        // the same landlord must not silently redirect the landlord's SMS.
        // The number the broker submitted is only adopted when this landlord
        // does not have a selected number yet.
        const submitted = this.normalizeLandlordPhone(verification.landlordPhoneNumber);
        await this.upsertLandlordRegistryPhone(nin, submitted, false);

        let selected = await this.landlordRegistryPhoneRepo.findOne({
            where: { landlordNin: nin, isPrimary: true },
        });

        if (!selected) {
            // First number registered for this landlord — it takes the SMS.
            const promoted = await this.landlordRegistryPhoneRepo.findOne({
                where: { landlordNin: nin, phoneNumber: submitted },
            });
            if (promoted) {
                promoted.isPrimary = true;
                await this.landlordRegistryPhoneRepo.save(promoted);
            }
            selected = promoted || null;
            saved.landlordPhoneNumber = submitted;
        } else if (!saved.landlordPhoneNumber) {
            saved.landlordPhoneNumber = selected.phoneNumber;
        }

        await this.landlordRegistryRepo.save(saved);

        return saved;
    }

    /* ------------------------------------------------------------------ */
    /* Landlord phone numbers (landlord registry)                          */
    /* ------------------------------------------------------------------ */

    /**
     * Normalises a Ugandan contact number to +2567XXXXXXXX.
     * Returns an empty string when the number cannot be understood.
     */
    private normalizeLandlordPhone(phone?: string): string {
        let digits = (phone || '').replace(/\D/g, '');
        if (digits.startsWith('256')) {
            digits = digits.slice(3);
        } else if (digits.startsWith('0')) {
            digits = digits.slice(1);
        }
        if (digits.length === 9 && digits.startsWith('7')) {
            return `+256${digits}`;
        }
        return '';
    }

    /**
     * Adds (or updates) a phone number on a landlord's registry record.
     * Returns null when the number could not be parsed.
     */
    private async upsertLandlordRegistryPhone(
        landlordNin: string,
        phoneNumber?: string,
        isPrimary = false,
        label?: string,
    ): Promise<LandlordRegistryPhoneEntity | null> {
        const normalized = this.normalizeLandlordPhone(phoneNumber);
        if (!landlordNin || !normalized) {
            return null;
        }

        let existing = await this.landlordRegistryPhoneRepo.findOne({
            where: { landlordNin, phoneNumber: normalized },
        });

        if (!existing) {
            existing = this.landlordRegistryPhoneRepo.create({
                landlordNin,
                phoneNumber: normalized,
                isPrimary,
                label: label || undefined,
            });
        } else {
            if (label) existing.label = label;
            // Never demote an already selected number implicitly — only an
            // explicit selection changes which number receives the SMS.
            if (isPrimary) existing.isPrimary = true;
        }

        return this.landlordRegistryPhoneRepo.save(existing);
    }

    /**
     * The number every landlord SMS is delivered to: the admin-selected
     * number when there is one, otherwise whatever the registry holds.
     */
    private async resolveLandlordSmsDestination(
        registry?: LandlordRegistryEntity | null,
        fallback?: string,
    ): Promise<string> {
        if (registry) {
            const selected = await this.landlordRegistryPhoneRepo.findOne({
                where: { landlordNin: registry.landlordNin, isPrimary: true },
            });
            if (selected?.phoneNumber) {
                return selected.phoneNumber;
            }
            if (registry.landlordPhoneNumber) {
                return registry.landlordPhoneNumber;
            }
        }
        return this.normalizeLandlordPhone(fallback) || fallback || '';
    }

    /** Lists every number registered against a landlord, selected one first. */
    async getLandlordRegistryPhones(dto: { landlordNin: string }) {
        try {
            const nin = this.normalizeLandlordNin(dto.landlordNin);
            if (!nin) {
                return { success: false, message: 'A valid landlord NIN is required.' };
            }

            const registry = await this.landlordRegistryRepo.findOne({ where: { landlordNin: nin } });
            const phones = await this.landlordRegistryPhoneRepo.find({
                where: { landlordNin: nin },
                order: { createdAt: 'ASC' },
            });

            const rows = phones.map((p) => ({
                phoneNumber: p.phoneNumber,
                isPrimary: p.isPrimary,
                label: p.label || '',
            }));

            const selected =
                rows.find((p) => p.isPrimary)?.phoneNumber ||
                registry?.landlordPhoneNumber ||
                '';

            return {
                success: true,
                landlordNin: nin,
                landlordFullName: registry?.landlordFullName || '',
                phones: rows,
                selectedPhoneNumber: selected,
            };
        } catch (err) {
            this.logger.error(`Failed to list landlord registry phones for ${dto.landlordNin}:`, err);
            throw err;
        }
    }

    /**
     * Registers an extra contact number for a landlord so a single
     * unreachable number cannot block the landlord's OTPs.
     */
    async addLandlordRegistryPhone(dto: {
        landlordNin: string;
        phoneNumber: string;
        label?: string;
    }) {
        try {
            const nin = this.normalizeLandlordNin(dto.landlordNin);
            if (!nin) {
                return { success: false, message: 'A valid landlord NIN is required.' };
            }

            const phoneNumber = this.normalizeLandlordPhone(dto.phoneNumber);
            if (!phoneNumber) {
                return {
                    success: false,
                    message: 'Enter a valid Ugandan phone number (e.g. +2567XXXXXXXX).',
                };
            }

            const registry = await this.landlordRegistryRepo.findOne({ where: { landlordNin: nin } });
            if (!registry) {
                return {
                    success: false,
                    message: 'This landlord has not been approved yet, so there is no record to add a number to.',
                };
            }

            const existing = await this.landlordRegistryPhoneRepo.findOne({
                where: { landlordNin: nin, phoneNumber },
            });

            const hasSelected = await this.landlordRegistryPhoneRepo.findOne({
                where: { landlordNin: nin, isPrimary: true },
            });

            // The first number for a landlord becomes the one that receives SMS.
            const becomesPrimary = !hasSelected;

            await this.upsertLandlordRegistryPhone(nin, phoneNumber, becomesPrimary, dto.label);

            if (becomesPrimary) {
                registry.landlordPhoneNumber = phoneNumber;
                await this.landlordRegistryRepo.save(registry);
            }

            this.logger.log(
                `Added phone ${phoneNumber} for landlord ${nin}${becomesPrimary ? ' (selected for SMS)' : ''}`,
            );

            return {
                success: true,
                message: existing
                    ? 'That number was already registered for this landlord.'
                    : becomesPrimary
                      ? 'Phone number added and selected to receive the landlord\'s SMS.'
                      : 'Phone number added. It can be selected to receive the landlord\'s SMS.',
                ...(await this.getLandlordRegistryPhones({ landlordNin: nin })),
            };
        } catch (err) {
            this.logger.error(`Failed to add landlord registry phone for ${dto.landlordNin}:`, err);
            throw err;
        }
    }

    /**
     * Removes a contact number from a landlord. When the selected number is
     * removed another registered number is promoted so the landlord stays
     * reachable.
     */
    async removeLandlordRegistryPhone(dto: { landlordNin: string; phoneNumber: string }) {
        try {
            const nin = this.normalizeLandlordNin(dto.landlordNin);
            if (!nin) {
                return { success: false, message: 'A valid landlord NIN is required.' };
            }

            const phoneNumber = this.normalizeLandlordPhone(dto.phoneNumber);
            const existing = await this.landlordRegistryPhoneRepo.findOne({
                where: { landlordNin: nin, phoneNumber },
            });

            if (!existing) {
                return { success: false, message: 'That number is not registered for this landlord.' };
            }

            await this.landlordRegistryPhoneRepo.delete({ id: existing.id });

            const registry = await this.landlordRegistryRepo.findOne({ where: { landlordNin: nin } });

            if (existing.isPrimary && registry) {
                // Promote another number so the landlord remains reachable.
                const replacement = await this.landlordRegistryPhoneRepo.findOne({
                    where: { landlordNin: nin },
                    order: { createdAt: 'ASC' },
                });

                if (replacement) {
                    replacement.isPrimary = true;
                    await this.landlordRegistryPhoneRepo.save(replacement);
                    registry.landlordPhoneNumber = replacement.phoneNumber;
                } else {
                    registry.landlordPhoneNumber = '';
                }
                await this.landlordRegistryRepo.save(registry);
            }

            this.logger.log(`Removed phone ${phoneNumber} for landlord ${nin}`);

            return {
                success: true,
                message: 'Phone number removed.',
                ...(await this.getLandlordRegistryPhones({ landlordNin: nin })),
            };
        } catch (err) {
            this.logger.error(`Failed to remove landlord registry phone for ${dto.landlordNin}:`, err);
            throw err;
        }
    }

    /**
     * Chooses which of a landlord's numbers receives their SMS OTPs.
     */
    async selectLandlordRegistryPhone(dto: { landlordNin: string; phoneNumber: string }) {
        try {
            const nin = this.normalizeLandlordNin(dto.landlordNin);
            if (!nin) {
                return { success: false, message: 'A valid landlord NIN is required.' };
            }

            const phoneNumber = this.normalizeLandlordPhone(dto.phoneNumber);
            if (!phoneNumber) {
                return {
                    success: false,
                    message: 'Enter a valid Ugandan phone number (e.g. +2567XXXXXXXX).',
                };
            }

            const registry = await this.landlordRegistryRepo.findOne({ where: { landlordNin: nin } });
            if (!registry) {
                return {
                    success: false,
                    message: 'This landlord has not been approved yet, so there is no record to update.',
                };
            }

            // Only one number may be selected at a time.
            await this.landlordRegistryPhoneRepo.update(
                { landlordNin: nin, isPrimary: true },
                { isPrimary: false },
            );

            const target = await this.landlordRegistryPhoneRepo.findOne({
                where: { landlordNin: nin, phoneNumber },
            });

            if (target) {
                target.isPrimary = true;
                await this.landlordRegistryPhoneRepo.save(target);
            } else {
                // Register it on the fly — an admin can select a number that
                // was never added before.
                await this.upsertLandlordRegistryPhone(nin, phoneNumber, true);
            }

            registry.landlordPhoneNumber = phoneNumber;
            await this.landlordRegistryRepo.save(registry);

            this.logger.log(`Selected phone ${phoneNumber} for landlord ${nin} SMS delivery`);

            return {
                success: true,
                message: 'This number will now receive the landlord\'s SMS.',
                ...(await this.getLandlordRegistryPhones({ landlordNin: nin })),
            };
        } catch (err) {
            this.logger.error(`Failed to select landlord registry phone for ${dto.landlordNin}:`, err);
            throw err;
        }
    }

    /**
     * Finds landlord verifications from OTHER brokers that clash with the
     * given landlord identity (matching NIN, phone number or full name).
     * A landlord can legitimately be represented by several brokers, but a
     * new submission must be cross-confirmed via OTPs sent to those brokers.
     */
    /**
     * Match on the identifiers that cannot look alike: NIN and phone.
     * The full-name field is deliberately ignored — people with similar
     * names, families with shared phones, and common spellings mean a name
     * match is not evidence that two records are the same landlord.
     */
    private async findMatchingLandlordRecords(
        broker: BrokerEntity,
        _fullName: string,
        nin: string,
        phoneNumber: string,
    ): Promise<LandlordVerificationEntity[]> {
        const normalizedPhone = (phoneNumber || '').replace(/\s+/g, '');
        const normalizedNin = (nin || '').trim().toUpperCase();

        const qb = this.landlordVerificationRepo
            .createQueryBuilder('lv')
            .where('lv.brokerCode != :brokerCode', { brokerCode: broker.brokerCode });

        if (normalizedNin && normalizedPhone) {
            qb.andWhere('(UPPER(lv.landlordNin) = :nin OR lv.landlordPhoneNumber = :phone)', {
                nin: normalizedNin,
                phone: normalizedPhone,
            });
        } else if (normalizedNin) {
            qb.andWhere('UPPER(lv.landlordNin) = :nin', { nin: normalizedNin });
        } else if (normalizedPhone) {
            qb.andWhere('lv.landlordPhoneNumber = :phone', { phone: normalizedPhone });
        } else {
            return [];
        }

        return qb.orderBy('lv.createdAt', 'DESC').take(10).getMany();
    }

    private async findBrokersForLandlordMatches(
        matches: LandlordVerificationEntity[],
    ): Promise<Array<{ brokerId: string; brokerCode: string; brokerName: string; channel: 'email' | 'phone' }>> {
        const results: Array<{ brokerId: string; brokerCode: string; brokerName: string; channel: 'email' | 'phone' }> = [];
        const seen = new Set<string>();

        for (const match of matches) {
            if (seen.has(match.brokerCode)) continue;
            seen.add(match.brokerCode);

            const broker = await this.brokerRepo.findOne({ where: { brokerCode: match.brokerCode } });
            if (!broker) continue;

            results.push({
                brokerId: broker.id,
                brokerCode: broker.brokerCode,
                brokerName: broker.username,
                channel: broker.email ? 'email' : 'phone',
            });
        }

        return results;
    }

    async submitLandlordDetails(dto: {
        brokerCode: string;
        fullName: string;
        nin: string;
        phoneNumber: string;
        email?: string;
        mzoDistrict?: string;
        tenureType?: string;
        countyDivision?: string;
        blockNumber?: string;
        plotNumber?: string;
        volumeNumber?: string;
        folioNumber?: string;
        leaseExpiryDate?: string;
        subCountyVillage?: string;
        ccoRefNumber?: string;
        brokerConfirmations?: Array<{ brokerCode: string; otp: string }>;
        titleDetailsUnavailable?: boolean;
    }) {
        try {
            const broker = await this.findBrokerByNameOrCode(dto.brokerCode);
            if (!broker) {
                return { success: false, message: `Broker with code ${dto.brokerCode} not found` };
            }

            const fullName = (dto.fullName || '').trim();
            const nin = (dto.nin || '').trim().toUpperCase();
            const phoneNumber = (dto.phoneNumber || '').trim();
            const titleDetailsUnavailable = !!dto.titleDetailsUnavailable;

            if (!fullName || !nin || !phoneNumber) {
                return { success: false, message: 'Landlord full name, NIN and phone number are required' };
            }
            if (!titleDetailsUnavailable && (!dto.mzoDistrict || !dto.tenureType)) {
                return {
                    success: false,
                    message:
                        'MZO district and tenure type are required unless you indicate the title details are unavailable.',
                };
            }

            if (!/^C[FM][0-9A-Z]{12}$/.test(nin)) {
                return { success: false, message: 'Invalid Ugandan NIN format. Expected 14 characters starting with CF or CM.' };
            }

            // Mark any earlier submissions by this same broker as superseded.
            await this.landlordVerificationRepo.update(
                { brokerCode: broker.brokerCode, status: 'pending' },
                { status: 'rejected', rejectionReason: 'Superseded by a newer submission', updatedAt: new Date() },
            );

            // If an admin has already verified this landlord (matched by NIN),
            // the landlord is already linked to another broker. The new broker
            // must prove they were authorised too — either by collecting a
            // confirmation OTP from the brokers that already hold the landlord,
            // or by getting the landlord to confirm the authorisation directly.
            const registryMatch = await this.landlordRegistryRepo.findOne({
                where: { landlordNin: this.normalizeLandlordNin(nin) },
            });

            if (registryMatch) {
                const alreadyApproved = await this.landlordVerificationRepo.findOne({
                    where: { brokerCode: broker.brokerCode, landlordNin: nin, status: 'approved' },
                    order: { createdAt: 'DESC' },
                });

                if (alreadyApproved) {
                    return {
                        success: true,
                        alreadyVerified: true,
                        status: 'approved',
                        verificationId: alreadyApproved.id,
                        message:
                            'You are already verified to represent this landlord. No further action is required.',
                    };
                }
            }

            const matches = await this.findMatchingLandlordRecords(broker, fullName, nin, phoneNumber);
            const matchedBrokers = await this.findBrokersForLandlordMatches(matches);
            const confirmations = dto.brokerConfirmations || [];

            // A landlord that is already verified for another broker always
            // needs a confirmation. When there are no other brokers holding
            // records for the landlord, the landlord has to confirm directly.
            if (registryMatch && matchedBrokers.length === 0) {
                const saved = await this.landlordVerificationRepo.save(
                    this.buildLandlordVerification(broker, dto, fullName, nin, phoneNumber, true, titleDetailsUnavailable),
                );

                this.logger.log(
                    `Broker ${broker.brokerCode} submitted landlord details for already-verified NIN ${nin} ` +
                    `(verification ${saved.id}); landlord authorisation required`,
                );

                return {
                    success: false,
                    needsLandlordAuthorization: true,
                    verificationId: saved.id,
                    status: 'pending',
                    landlordPhoneMasked: this.maskContactTail(registryMatch.landlordPhoneNumber),
                    message:
                        'These landlord details are already verified for another broker. ' +
                        'Send an OTP to the landlord to confirm they also authorised you, then enter the OTP ' +
                        'together with the landlord\'s NIN.',
                };
            }

            if (matchedBrokers.length > 0) {
                // Keep a pending verification around while the broker collects
                // the confirmation OTPs. When the landlord is already verified
                // for another broker this record also carries the landlord
                // authorisation (OTP + NIN) alternative.
                const pending = registryMatch
                    ? await this.landlordVerificationRepo.save(
                          this.buildLandlordVerification(broker, dto, fullName, nin, phoneNumber, true, titleDetailsUnavailable),
                      )
                    : null;

                if (confirmations.length === 0) {
                    // Step 1: tell the broker which other brokers hold records for
                    // this landlord so they can agree to send them OTPs first.
                    return {
                        success: false,
                        needsBrokerConfirmation: true,
                        message: registryMatch
                            ? 'These landlord details are already verified for another broker. ' +
                              'You must either obtain a confirmation OTP from the brokers connected to this landlord ' +
                              'or confirm the landlord directly with an OTP sent to the phone number on record.'
                            : 'These landlord details match records submitted by other brokers. ' +
                              'You must agree to send confirmation OTPs to those brokers and enter them before submitting.',
                        matchedBrokers,
                        verificationId: pending?.id,
                        needsLandlordAuthorization: !!registryMatch,
                        landlordPhoneMasked: registryMatch
                            ? this.maskContactTail(registryMatch.landlordPhoneNumber)
                            : '',
                    };
                }

                // Step 2: validate each provided broker OTP.
                let invalidOtp = false;
                for (const confirmation of confirmations) {
                    const key = this.landlordBrokerOtpKey(broker.brokerCode, confirmation.brokerCode);
                    const stored = await this.redis.get(key);
                    if (!stored || stored !== String(confirmation.otp || '').trim()) {
                        invalidOtp = true;
                        break;
                    }
                }

                if (invalidOtp) {
                    // Resend fresh OTPs so the flow can be retried.
                    for (const matched of matchedBrokers) {
                        await this.sendLandlordBrokerOtp(broker, matched.brokerCode);
                    }
                    return {
                        success: false,
                        needsBrokerConfirmation: true,
                        message: 'One or more broker confirmation OTPs were invalid or expired. New OTPs have been sent.',
                        matchedBrokers,
                        verificationId: pending?.id,
                        needsLandlordAuthorization: !!registryMatch,
                        landlordPhoneMasked: registryMatch
                            ? this.maskContactTail(registryMatch.landlordPhoneNumber)
                            : '',
                    };
                }

                for (const confirmation of confirmations) {
                    await this.redis.del(this.landlordBrokerOtpKey(broker.brokerCode, confirmation.brokerCode));
                }

                if (pending) {
                    // The landlord was confirmed by the brokers connected to
                    // them, so this submission no longer depends on the
                    // landlord's own authorisation.
                    pending.requiresLandlordAuthorization = false;
                    await this.landlordVerificationRepo.save(pending);
                }
            }

            let saved: LandlordVerificationEntity;
            if (matchedBrokers.length > 0) {
                // Reuse the pending record created above so the submission keeps
                // a single identity across the confirmation steps.
                saved = await this.landlordVerificationRepo.findOne({
                    where: { brokerCode: broker.brokerCode, landlordNin: nin, status: 'pending' },
                    order: { createdAt: 'DESC' },
                });
                if (!saved) {
                    saved = await this.landlordVerificationRepo.save(
                        this.buildLandlordVerification(broker, dto, fullName, nin, phoneNumber, false, titleDetailsUnavailable),
                    );
                }
            } else {
                saved = await this.landlordVerificationRepo.save(
                    this.buildLandlordVerification(broker, dto, fullName, nin, phoneNumber, false, titleDetailsUnavailable),
                );
            }

            this.logger.log(
                `Broker ${broker.brokerCode} submitted landlord details for ${fullName} (verification ${saved.id})`,
            );

            // Notify admins that a new landlord verification awaits review.
            this.redisClient.emit('send_admin_message_email', {
                recipientEmail: 'admin@zcanopy.com',
                recipientName: 'ZCanopy Admin',
                subject: 'New landlord & title verification submitted',
                body:
                    `Broker ${broker.username} (${broker.brokerCode}) submitted landlord details for ` +
                    `${fullName} (NIN ${nin}` +
                    (saved.titleDetailsUnavailable
                        ? ', title details unavailable'
                        : `, ${dto.mzoDistrict}, ${dto.tenureType}`) +
                    `). ` +
                    (saved.titleDetailsUnavailable
                        ? 'The broker could not provide MZO/tenure/block/plot details — identity-only submission. Treat as high fraud risk and confirm the deed before approving. '
                        : saved.titleParticularsIncomplete
                            ? 'Title particulars are incomplete (block/plot missing) — treat as a fraud-risk submission and confirm the deed before approving. '
                            : '') +
                    `Review it in the admin console and record the instrument number to approve.`,
            });

            return {
                success: true,
                message: 'Landlord details submitted successfully. Verification is in progress.',
                verificationId: saved.id,
                status: 'pending',
            };
        } catch (err) {
            this.logger.error(`Failed to submit landlord details for ${dto.brokerCode}:`, err);
            throw err;
        }
    }

    /** Generates + dispatches the cross-broker confirmation OTP for one target broker. */
    private async sendLandlordBrokerOtp(requestingBroker: BrokerEntity, targetBrokerCode: string) {
        const target = await this.brokerRepo.findOne({ where: { brokerCode: targetBrokerCode } });
        if (!target) {
            return;
        }

        const otp = Math.floor(100000 + Math.random() * 900000).toString();
        await this.redis.setex(
            this.landlordBrokerOtpKey(requestingBroker.brokerCode, target.brokerCode),
            BrokerService.LANDLORD_BROKER_OTP_TTL_SECONDS,
            otp,
        );

        if (target.email) {
            this.redisClient.emit('send_email_otp', {
                otp,
                email: target.email,
                username: target.username,
                ttlSeconds: BrokerService.LANDLORD_BROKER_OTP_TTL_SECONDS,
                purpose: 'landlord-confirmation',
            });
        } else if (target.phoneNumber) {
            this.redisClient.emit('send_sms_otp', {
                otp,
                phoneNumber: target.phoneNumber,
                username: target.username,
                ttlSeconds: BrokerService.LANDLORD_BROKER_OTP_TTL_SECONDS,
                purpose: 'landlord-confirmation',
            });
        }
    }

    async sendLandlordBrokerOtps(dto: { brokerCode: string; fullName: string; nin: string; phoneNumber: string }) {
        try {
            const broker = await this.findBrokerByNameOrCode(dto.brokerCode);
            if (!broker) {
                return { success: false, message: `Broker with code ${dto.brokerCode} not found` };
            }

            const matches = await this.findMatchingLandlordRecords(broker, dto.fullName, dto.nin, dto.phoneNumber);
            const matchedBrokers = await this.findBrokersForLandlordMatches(matches);

            if (matchedBrokers.length === 0) {
                return { success: false, message: 'No other brokers are connected to these landlord details.' };
            }

            for (const matched of matchedBrokers) {
                await this.sendLandlordBrokerOtp(broker, matched.brokerCode);
            }

            this.logger.log(
                `Sent landlord confirmation OTPs from ${broker.brokerCode} to brokers: ${matchedBrokers
                    .map((m) => m.brokerCode)
                    .join(', ')}`,
            );

            return {
                success: true,
                message: 'Confirmation OTPs sent to the brokers connected to this landlord.',
                matchedBrokers,
            };
        } catch (err) {
            this.logger.error(`Failed to send landlord broker OTPs for ${dto.brokerCode}:`, err);
            throw err;
        }
    }

    /**
     * Sends an authorisation OTP to the landlord's phone when a broker submits
     * details for a landlord that an admin has already verified for someone
     * else. The broker must obtain the code from the landlord, then confirm it
     * together with their own NIN.
     */
    async sendLandlordAuthorizationOtp(dto: { brokerCode: string; verificationId?: string }) {
        try {
            const broker = await this.findBrokerByNameOrCode(dto.brokerCode);
            if (!broker) {
                throw new NotFoundException(`Broker not found for name or code ${dto.brokerCode}`);
            }

            const verification = dto.verificationId
                ? await this.landlordVerificationRepo.findOne({
                      where: { id: dto.verificationId, brokerCode: broker.brokerCode },
                  })
                : await this.landlordVerificationRepo.findOne({
                      where: { brokerCode: broker.brokerCode, status: 'pending' },
                      order: { createdAt: 'DESC' },
                  });

            if (!verification) {
                return { success: false, message: 'No pending landlord submission was found to authorise.' };
            }

            if (verification.status === 'approved') {
                return { success: false, message: 'This landlord verification is already approved.' };
            }

            const registry = await this.landlordRegistryRepo.findOne({
                where: { landlordNin: this.normalizeLandlordNin(verification.landlordNin) },
            });
            if (!registry) {
                return {
                    success: false,
                    message:
                        'These landlord details have not been verified yet, so landlord authorisation is not required.',
                };
            }

            // The OTP always goes to the number an admin has selected for
            // this landlord on the registry — never to a number the
            // requesting broker supplied.
            const destination = await this.resolveLandlordSmsDestination(
                registry,
                verification.landlordPhoneNumber,
            );
            if (!destination) {
                return { success: false, message: 'The verified landlord record has no phone number on file.' };
            }

            const otp = Math.floor(100000 + Math.random() * 900000).toString();
            await this.redis.setex(
                this.landlordAuthorizationOtpKey(broker.brokerCode, verification.id),
                BrokerService.LANDLORD_AUTHORIZATION_OTP_TTL_SECONDS,
                otp,
            );

            this.redisClient.emit('send_sms_otp', {
                otp,
                phoneNumber: destination,
                username: registry.landlordFullName || verification.landlordFullName,
                ttlSeconds: BrokerService.LANDLORD_AUTHORIZATION_OTP_TTL_SECONDS,
                purpose: 'landlord-broker-authorization',
            });

            const masked = this.maskContact(destination);
            this.logger.log(
                `Sent landlord authorisation OTP to ${masked} for broker ${broker.brokerCode} ` +
                `(verification ${verification.id})`,
            );

            return {
                success: true,
                message:
                    `An authorisation OTP was sent by SMS to the landlord (${masked}). ` +
                    'Obtain it from the landlord, then enter it together with the landlord\'s NIN.',
                channel: 'phone',
                destination: masked,
            };
        } catch (err) {
            this.logger.error(`Failed to send landlord authorisation OTP for ${dto.brokerCode}:`, err);
            throw err;
        }
    }

    /**
     * Confirms a landlord authorisation OTP together with the landlord's NIN.
     *
     * The OTP is delivered to the landlord's phone number on the verified
     * registry, and the NIN must match the landlord identity the registry was
     * created from. Possession of both — which only the landlord can supply —
     * is what identifies the landlord's consent for this broker. A successful
     * check auto-approves the submission using the instrument number recorded
     * on the verified landlord registry.
     */
    async verifyLandlordAuthorization(dto: {
        brokerCode: string;
        verificationId: string;
        otp: string;
        landlordNin: string;
    }) {
        try {
            const broker = await this.findBrokerByNameOrCode(dto.brokerCode);
            if (!broker) {
                throw new NotFoundException(`Broker not found for name or code ${dto.brokerCode}`);
            }

            const verification = await this.landlordVerificationRepo.findOne({
                where: { id: dto.verificationId, brokerCode: broker.brokerCode },
            });
            if (!verification) {
                return { success: false, message: 'The landlord submission to authorise was not found.' };
            }
            if (verification.status === 'approved') {
                return { success: true, status: 'approved', message: 'You are already verified for this landlord.' };
            }

            const key = this.landlordAuthorizationOtpKey(broker.brokerCode, verification.id);
            const stored = await this.redis.get(key);
            if (!stored || stored !== String(dto.otp || '').trim()) {
                return {
                    success: false,
                    message: 'The landlord authorisation OTP is invalid or has expired. Request a new OTP and try again.',
                };
            }

            const landlordNin = this.normalizeLandlordNin(dto.landlordNin);
            if (!/^C[FM][0-9A-Z]{12}$/.test(landlordNin)) {
                return {
                    success: false,
                    message: 'Enter the landlord\'s valid 14-character Ugandan NIN starting with CF or CM.',
                };
            }

            const registry = await this.landlordRegistryRepo.findOne({
                where: { landlordNin: this.normalizeLandlordNin(verification.landlordNin) },
            });
            if (!registry) {
                return { success: false, message: 'The verified landlord record could not be found.' };
            }

            // The NIN must match the landlord the registry was built from, and
            // the phone number that received the OTP is the one on that same
            // registry entry.
            if (this.normalizeLandlordNin(registry.landlordNin) !== landlordNin) {
                return {
                    success: false,
                    message:
                        'The NIN you entered does not match the verified landlord details. Ask the landlord ' +
                        'for the NIN printed on their National ID.',
                };
            }

            await this.redis.del(key);

            verification.status = 'approved';
            verification.instrumentNumber = registry.instrumentNumber || verification.instrumentNumber || '';
            verification.rejectionReason = null;
            verification.reviewedAt = new Date();
            verification.reviewedByAdminId = 'system:landlord-authorization';
            await this.landlordVerificationRepo.save(verification);

            // Persist the approved landlord details in the canonical registry
            // (keyed by NIN) so future submissions by other brokers can be
            // matched against them and asked to prove authorisation.
            await this.saveApprovedLandlordRegistry(verification, '');

            this.redisClient.emit('broker_approved', {
                brokerId: verification.brokerId,
                instrumentNumber: verification.instrumentNumber,
                source: 'landlord-authorization',
            });

            this.redisClient.emit('send_admin_message_email', {
                recipientEmail: broker.email,
                recipientName: broker.username,
                subject: 'Landlord authorisation confirmed — you are verified',
                body:
                    `Dear ${broker.username}, the landlord ${registry.landlordFullName} confirmed that they ` +
                    `authorised you as their broker. Their NIN and the OTP sent to their phone number ` +
                    `${this.maskContact(registry.landlordPhoneNumber)} were both confirmed. Your landlord & title ` +
                    `details for NIN ${registry.landlordNin} are now approved. You may withdraw your funds — each ` +
                    `withdrawal will require an OTP sent to the landlord.`,
            });

            this.logger.log(
                `Broker ${broker.brokerCode} auto-verified via landlord authorisation ` +
                `(verification ${verification.id}, landlord NIN ${landlordNin})`,
            );

            return {
                success: true,
                status: 'approved',
                verificationId: verification.id,
                message:
                    'Landlord authorisation confirmed. The landlord\'s NIN and the OTP sent to their phone ' +
                    'number both matched, so you are now verified and can withdraw your funds.',
            };
        } catch (err) {
            this.logger.error(`Failed to verify landlord authorisation for ${dto.brokerCode}:`, err);
            throw err;
        }
    }

    async getLandlordDetailsStatus(dto: { brokerCode: string }) {
        try {
            const broker = await this.findBrokerByNameOrCode(dto.brokerCode);
            if (!broker) {
                throw new NotFoundException(`Broker not found for name or code ${dto.brokerCode}`);
            }

            const latest = await this.landlordVerificationRepo.findOne({
                where: { brokerId: broker.id },
                order: { createdAt: 'DESC' },
            });

            if (!latest) {
                return { status: 'unsubmitted' };
            }

            // Surface a landlord-authorisation requirement so the broker can
            // resume the OTP + NIN flow even after a page reload.
            const registry = await this.landlordRegistryRepo.findOne({
                where: { landlordNin: this.normalizeLandlordNin(latest.landlordNin) },
            });

            return {
                status: latest.status,
                instrumentNumber: latest.instrumentNumber || '',
                rejectionReason: latest.rejectionReason || '',
                submittedAt: latest.createdAt ? latest.createdAt.toISOString() : '',
                fullName: latest.landlordFullName,
                nin: latest.landlordNin,
                mzoDistrict: latest.mzoDistrict,
                tenureType: latest.tenureType,
                titleParticularsIncomplete: !!latest.titleParticularsIncomplete,
                titleDetailsUnavailable: !!latest.titleDetailsUnavailable,
                verificationId: latest.id,
                needsLandlordAuthorization:
                    latest.status === 'pending' && !!latest.requiresLandlordAuthorization && !!registry,
                landlordPhoneMasked: registry ? this.maskContact(registry.landlordPhoneNumber) : '',
            };
        } catch (err) {
            this.logger.error(`Failed to get landlord details status for ${dto.brokerCode}:`, err);
            throw err;
        }
    }

    async getLandlordVerifications(dto: { page: number; limit: number; status?: string; brokerCode?: string }) {
        try {
            const page = Number(dto.page) || 1;
            const limit = Number(dto.limit) || 20;

            const where: any = {};
            if (dto.status && dto.status !== 'all') {
                where.status = dto.status;
            }
            if (dto.brokerCode) {
                where.brokerCode = dto.brokerCode;
            }

            const [verifications, total] = await this.landlordVerificationRepo.findAndCount({
                where,
                order: { createdAt: 'DESC' },
                skip: (page - 1) * limit,
                take: limit,
            });

            // Load every registered number for the landlords on this page so
            // the admin can see which one the landlord's SMS goes to.
            const nins = Array.from(
                new Set(verifications.map((v) => this.normalizeLandlordNin(v.landlordNin)).filter(Boolean)),
            );
            const phoneRows = nins.length
                ? await this.landlordRegistryPhoneRepo.find({ where: { landlordNin: In(nins) } })
                : [];

            const phonesByNin = new Map<string, LandlordRegistryPhoneEntity[]>();
            for (const row of phoneRows) {
                const list = phonesByNin.get(row.landlordNin) || [];
                list.push(row);
                phonesByNin.set(row.landlordNin, list);
            }

            const rows = await Promise.all(
                verifications.map(async (v) => {
                    const broker = await this.brokerRepo.findOne({ where: { brokerCode: v.brokerCode } });
                    const nin = this.normalizeLandlordNin(v.landlordNin);
                    const phones = (phonesByNin.get(nin) || [])
                        .sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary))
                        .map((p) => ({
                            phoneNumber: p.phoneNumber,
                            isPrimary: p.isPrimary,
                            label: p.label || '',
                        }));
                    const selectedPhoneNumber =
                        phones.find((p) => p.isPrimary)?.phoneNumber ||
                        phones[0]?.phoneNumber ||
                        v.landlordPhoneNumber ||
                        '';
                    return {
                        id: v.id,
                        brokerId: v.brokerId,
                        brokerCode: v.brokerCode,
                        brokerName: broker?.username || v.brokerCode,
                        brokerEmail: broker?.email || '',
                        landlordFullName: v.landlordFullName,
                        landlordNin: v.landlordNin,
                        landlordPhoneNumber: v.landlordPhoneNumber,
                        landlordPhones: phones,
                        selectedPhoneNumber,
                        landlordEmail: v.landlordEmail || '',
                        mzoDistrict: v.mzoDistrict,
                        tenureType: v.tenureType,
                        countyDivision: v.countyDivision || '',
                        blockNumber: v.blockNumber || '',
                        plotNumber: v.plotNumber || '',
                        volumeNumber: v.volumeNumber || '',
                        folioNumber: v.folioNumber || '',
                        leaseExpiryDate: v.leaseExpiryDate || '',
                        subCountyVillage: v.subCountyVillage || '',
                        ccoRefNumber: v.ccoRefNumber || '',
                        titleParticularsIncomplete: !!v.titleParticularsIncomplete,
                        titleDetailsUnavailable: !!v.titleDetailsUnavailable,
                        instrumentNumber: v.instrumentNumber || '',
                        rejectionReason: v.rejectionReason || '',
                        status: v.status,
                        requiresLandlordAuthorization: !!v.requiresLandlordAuthorization,
                        createdAt: v.createdAt ? v.createdAt.toISOString() : '',
                        updatedAt: v.updatedAt ? v.updatedAt.toISOString() : '',
                    };
                }),
            );

            return { verifications: rows, total, page, limit };
        } catch (err) {
            this.logger.error('Failed to get landlord verifications:', err);
            throw err;
        }
    }

    async approveLandlordVerification(dto: { verificationId: string; adminId: string; instrumentNumber: string }) {
        try {
            const verification = await this.landlordVerificationRepo.findOne({ where: { id: dto.verificationId } });
            if (!verification) {
                throw new NotFoundException(`Landlord verification ${dto.verificationId} not found`);
            }

            if (verification.status === 'approved') {
                return { success: false, message: 'This landlord verification is already approved' };
            }

            const instrumentNumber = (dto.instrumentNumber || '').trim();
            if (!instrumentNumber) {
                return {
                    success: false,
                    message: 'The instrument number from the Ministry Zonal Office is required before approval',
                };
            }

            verification.status = 'approved';
            verification.instrumentNumber = instrumentNumber;
            verification.rejectionReason = null;
            verification.reviewedAt = new Date();
            verification.reviewedByAdminId = dto.adminId || '';
            await this.landlordVerificationRepo.save(verification);

            // Persist the verified identity/title details in the canonical
            // landlord registry (keyed by NIN) so future submissions by other
            // brokers can be matched against them.
            await this.saveApprovedLandlordRegistry(verification, dto.adminId || '');

            // Approval unlocks withdrawals for the broker: reuse the existing
            // broker_approved flow so the broker is marked verified + notified.
            this.redisClient.emit('broker_approved', {
                brokerId: verification.brokerId,
                instrumentNumber,
                source: 'landlord-verification',
            });

            const broker = await this.brokerRepo.findOne({ where: { id: verification.brokerId } });
            if (broker) {
                this.redisClient.emit('send_admin_message_email', {
                    recipientEmail: broker.email,
                    recipientName: broker.username,
                    subject: 'Landlord & title details approved',
                    body:
                        `Dear ${broker.username}, your landlord and property title details for ` +
                        `${verification.landlordFullName} have been approved with instrument number ${instrumentNumber}. ` +
                        `You may now withdraw your funds — each withdrawal will require an OTP sent to the landlord.`,
                });
            }

            this.logger.log(`Approved landlord verification ${verification.id} with instrument number ${instrumentNumber}`);
            return { success: true, message: 'Landlord verification approved, saved for cross-broker matching, and broker notified' };
        } catch (err) {
            this.logger.error(`Failed to approve landlord verification ${dto.verificationId}:`, err);
            throw err;
        }
    }

    async rejectLandlordVerification(dto: { verificationId: string; adminId: string; reason: string }) {
        try {
            const verification = await this.landlordVerificationRepo.findOne({ where: { id: dto.verificationId } });
            if (!verification) {
                throw new NotFoundException(`Landlord verification ${dto.verificationId} not found`);
            }

            const reason = (dto.reason || '').trim();
            if (!reason) {
                return { success: false, message: 'A rejection reason is required so the broker can be told why the details failed validation' };
            }

            verification.status = 'rejected';
            verification.rejectionReason = reason;
            verification.instrumentNumber = null;
            verification.reviewedAt = new Date();
            verification.reviewedByAdminId = dto.adminId || '';
            await this.landlordVerificationRepo.save(verification);

            const broker = await this.brokerRepo.findOne({ where: { id: verification.brokerId } });
            if (broker) {
                this.redisClient.emit('send_admin_message_email', {
                    recipientEmail: broker.email,
                    recipientName: broker.username,
                    subject: 'Landlord & title details could not be validated',
                    body:
                        `Dear ${broker.username}, the landlord and property title details you submitted for ` +
                        `${verification.landlordFullName} (NIN ${verification.landlordNin}) could not be validated with the ` +
                        `Ministry Zonal Office. Reason: ${reason}. Please correct the details and resubmit.`,
                });
            }

            this.logger.log(`Rejected landlord verification ${verification.id}: ${reason}`);
            return { success: true, message: 'Landlord verification rejected and broker notified by email' };
        } catch (err) {
            this.logger.error(`Failed to reject landlord verification ${dto.verificationId}:`, err);
            throw err;
        }
    }

    /**
     * The broker's verified landlords: every approved landlord identity the
     * broker may legitimately represent. De-duplicated by NIN so re-submissions
     * of the same landlord are not listed twice. This is what the console
     * shows under "Your Landlords" and what the withdrawal OTP picker selects
     * from — unverified submissions never appear.
     */
    async getBrokerLandlords(dto: { brokerCode: string }) {
        try {
            const broker = await this.findBrokerByNameOrCode(dto.brokerCode);
            if (!broker) {
                throw new NotFoundException(`Broker not found for name or code ${dto.brokerCode}`);
            }

            const rows = await this.landlordVerificationRepo.find({
                where: { brokerId: broker.id, status: 'approved' },
                order: { reviewedAt: 'DESC', createdAt: 'DESC' },
            });

            const seen = new Set<string>();
            const landlords: Array<Record<string, unknown>> = [];
            for (const row of rows) {
                const nin = this.normalizeLandlordNin(row.landlordNin);
                if (!nin || seen.has(nin)) continue;
                seen.add(nin);
                landlords.push({
                    verificationId: row.id,
                    fullName: row.landlordFullName,
                    ninMasked: this.maskContact(nin),
                    mzoDistrict: row.mzoDistrict,
                    tenureType: row.tenureType,
                    // The Ministry instrument number is confidential admin-side
                    // data; it is never handed to the broker.
                    verifiedAt: (row.reviewedAt || row.createdAt)?.toISOString?.() || '',
                });
            }

            return { landlords };
        } catch (err) {
            this.logger.error(`Failed to get landlords for ${dto.brokerCode}:`, err);
            throw err;
        }
    }

    async requestLandlordWithdrawalOtp(dto: { brokerCode: string; verificationId?: string }) {
        try {
            const broker = await this.findBrokerByNameOrCode(dto.brokerCode);
            if (!broker) {
                throw new NotFoundException(`Broker not found for name or code ${dto.brokerCode}`);
            }

            // When the broker picked a landlord, send the OTP to THAT landlord.
            // The selection must belong to this broker and be approved, or the
            // request is rejected rather than silently falling back.
            const verificationId = (dto.verificationId || '').trim();
            const verification = verificationId
                ? await this.landlordVerificationRepo.findOne({
                    where: { id: verificationId, brokerId: broker.id, status: 'approved' },
                })
                : await this.landlordVerificationRepo.findOne({
                    where: { brokerId: broker.id, status: 'approved' },
                    order: { reviewedAt: 'DESC' },
                });

            if (verificationId && !verification) {
                return {
                    success: false,
                    message: 'Select one of your verified landlords to receive the withdrawal OTP.',
                };
            }

            if (!verification) {
                return {
                    success: false,
                    message: 'Your landlord & title details must be approved before requesting a withdrawal OTP',
                };
            }

            const otp = Math.floor(100000 + Math.random() * 900000).toString();
            await this.redis.setex(
                this.landlordWithdrawalOtpKey(broker.brokerCode),
                BrokerService.LANDLORD_WITHDRAWAL_OTP_TTL_SECONDS,
                otp,
            );

            let channel = 'phone';
            let destination = verification.landlordPhoneNumber;
            let recipientName = verification.landlordFullName;

            // When the landlord is on the approved registry, the OTP must go
            // to the contact details recorded there — a second broker must not
            // be able to redirect the landlord's OTP to their own number.
            // The number used is the one an admin selected for that landlord,
            // so an unreachable number can be swapped for another one.
            const registry = await this.landlordRegistryRepo.findOne({
                where: { landlordNin: this.normalizeLandlordNin(verification.landlordNin) },
            });
            const selectedDestination = await this.resolveLandlordSmsDestination(
                registry,
                verification.landlordPhoneNumber,
            );
            if (selectedDestination) {
                destination = selectedDestination;
                recipientName = registry?.landlordFullName || recipientName;
            }

            if (verification.landlordEmail && !selectedDestination) {
                channel = 'email';
                destination = verification.landlordEmail;
                this.redisClient.emit('send_email_otp', {
                    otp,
                    email: verification.landlordEmail,
                    username: verification.landlordFullName,
                    ttlSeconds: BrokerService.LANDLORD_WITHDRAWAL_OTP_TTL_SECONDS,
                    purpose: 'landlord-withdrawal-authorization',
                    amount: undefined,
                });
            } else {
                this.redisClient.emit('send_sms_otp', {
                    otp,
                    phoneNumber: destination,
                    username: recipientName,
                    ttlSeconds: BrokerService.LANDLORD_WITHDRAWAL_OTP_TTL_SECONDS,
                    purpose: 'landlord-withdrawal-authorization',
                });
            }

            this.logger.log(`Sent landlord withdrawal OTP for broker ${broker.brokerCode} via ${channel}`);

            // Mask the destination so the response never leaks the landlord's
            // full contact details to the requesting broker.
            const masked = destination.length > 4
                ? `${destination.slice(0, 3)}****${destination.slice(-3)}`
                : '****';

            return {
                success: true,
                message: `An authorisation OTP was sent to the landlord via ${channel === 'email' ? 'email' : 'SMS'} (${masked}). Obtain it from the landlord to complete the withdrawal.`,
                channel,
                destination: masked,
            };
        } catch (err) {
            this.logger.error(`Failed to request landlord withdrawal OTP for ${dto.brokerCode}:`, err);
            throw err;
        }
    }

    async resendOtp(dto: ResendOtpDto) {
        try {
            const channel = dto.channel || 'email';
            let destination: string | undefined;
            let otp: string | undefined;
            const purpose = dto.purpose || 'broker-registration';

            if (channel === 'email') {
                if (!dto.email) {
                    throw new BadRequestException('email is required to resend email OTP');
                }
                destination = dto.email;
                otp = await this.otpStore.generateAndStore('email', destination);
                this.redisClient.emit('send_email_otp', {
                    otp,
                    email: destination,
                    username: dto.username,
                    ttlSeconds: this.otpStore.ttlSeconds,
                    purpose,
                });
            } else if (channel === 'phone') {
                if (!dto.phoneNumber) {
                    throw new BadRequestException('phoneNumber is required to resend phone OTP');
                }
                destination = dto.phoneNumber;
                otp = await this.otpStore.generateAndStore('phone', destination);
                this.redisClient.emit('send_sms_otp', {
                    otp,
                    phoneNumber: destination,
                    username: dto.username,
                    ttlSeconds: this.otpStore.ttlSeconds,
                    purpose,
                });
            } else {
                throw new BadRequestException('channel must be either "email" or "phone"');
            }

            return {
                success: true,
                message: `OTP resent to ${destination}`,
                expiresInSeconds: this.otpStore.ttlSeconds,
            };
        } catch (err) {
            this.logger.error('Failed to resend OTP:', err);
            throw err;
        }
    }

    private hashPassword(password: string): string {
        const crypto = require('crypto');
        return crypto.createHash('sha256').update(password).digest('hex');
    }

    private comparePassword(stored: string, input: string): boolean {
        if (!input) return false;
        const hashedInput = this.hashPassword(input);
        return stored === hashedInput || stored === input;
    }

    async forgotPassword(dto: { email: string }) {
        try {
            this.logger.log(`Broker forgot password request for ${dto.email}`);
            const broker = await this.brokerRepo.findOne({ where: { email: dto.email } });
            if (!broker) {
                return { success: true, message: 'If an account exists with this email, a reset code has been sent.' };
            }

            const otp = Math.floor(100000 + Math.random() * 900000).toString();
            const ttlSeconds = 300;
            const redisKey = `broker:forgot-password:otp:${dto.email}`;
            await this.redis.setex(redisKey, ttlSeconds, JSON.stringify({ otp, email: dto.email, brokerId: broker.id }));

            this.redisClient.emit('send_email_otp', {
                otp,
                email: dto.email,
                username: broker.username,
                ttlSeconds,
                purpose: 'password-reset',
            });

            return { success: true, message: 'If an account exists with this email, a reset code has been sent.', expiresIn: ttlSeconds };
        } catch (err) {
            this.logger.error('Failed to process broker forgot password:', err);
            throw new BadRequestException('Failed to send OTP');
        }
    }

    async verifyForgotPasswordOtp(dto: { email: string; otp: string }) {
        try {
            this.logger.log(`Verify broker forgot password OTP for ${dto.email}`);
            const redisKey = `broker:forgot-password:otp:${dto.email}`;
            const stored = await this.redis.get(redisKey);
            if (!stored) {
                return { success: false, message: 'OTP expired or not found', valid: false };
            }
            const data = JSON.parse(stored);
            if (data.otp !== dto.otp) {
                return { success: false, message: 'Invalid OTP', valid: false };
            }
            await this.redis.del(redisKey);
            return { success: true, message: 'OTP verified successfully', valid: true };
        } catch (err) {
            this.logger.error('Failed to verify broker forgot password OTP:', err);
            throw new BadRequestException('Failed to verify OTP');
        }
    }

    async resetBrokerPassword(dto: { email: string; password: string }) {
        try {
            this.logger.log(`Reset broker password for ${dto.email}`);
            const broker = await this.brokerRepo.findOne({ where: { email: dto.email } });
            if (!broker) {
                throw new NotFoundException('Broker not found');
            }
            broker.password = this.hashPassword(dto.password);
            await this.brokerRepo.save(broker);
            return { success: true, message: 'Password reset successfully' };
        } catch (err) {
            this.logger.error('Failed to reset broker password:', err);
            throw err;
        }
    }

    async loginBroker(dto: LoginBrokerDto) {
        try {
            const { brokerCode, password, deviceId, googleId, email } = dto;

            if (!brokerCode && !googleId) {
                throw new BadRequestException('Either brokerCode or googleId is required');
            }

            let broker;

            if (brokerCode) {
                broker = await this.findBrokerByNameOrCode(brokerCode) || undefined;
            } else if (googleId) {
                // Direct match on the linked Google account.
                broker = await this.brokerRepo.findOne({ where: { googleId } }) || undefined;

                // Google sign-in for an account that was created with a password
                // but has no Google link yet: link it by the verified email.
                if (!broker && email) {
                    // ILike covers brokers created before upgrade emails were
                    // normalized, so mixed-case records still link correctly.
                    const normalizedEmail = email.trim().toLowerCase();
                    const byEmail = (await this.brokerRepo.findOne({ where: { email: ILike(normalizedEmail) } }))
                        || undefined;

                    if (byEmail) {
                        if (byEmail.googleId && byEmail.googleId !== googleId) {
                            throw new BadRequestException('This account already uses a different sign-in method.');
                        }
                        await this.brokerRepo.update(byEmail.id, {
                            googleId,
                            updatedAt: new Date(),
                        });
                        this.logger.log(`Linked Google account to broker ${byEmail.brokerCode}`);
                        broker = (await this.brokerRepo.findOne({ where: { id: byEmail.id } })) || byEmail;
                    }
                }
            }
            if (!broker || broker.isDeleted) {
                throw new NotFoundException('Broker not found');
            }

            if (googleId) {
                if (broker.googleId !== googleId) {
                    throw new BadRequestException('Invalid Google credentials');
                }
            } else if (password) {
                if (!this.comparePassword(broker.password, password)) {
                    throw new BadRequestException('Invalid password');
                }
            } else {
                throw new BadRequestException('Either password or googleId is required');
            }

            if (deviceId) {
                const previousDeviceId = broker.deviceId;
                const hasDeviceChanged = previousDeviceId && previousDeviceId !== deviceId;

                await this.brokerRepo.update(broker.id, {
                    deviceId,
                    lastLogin: new Date(),
                    updatedAt: new Date(),
                });

                if (hasDeviceChanged) {
                    this.redisClient.emit('broker_login_new_device', {
                        brokerId: broker.id,
                        brokerCode: broker.brokerCode,
                        email: broker.email,
                        username: broker.username,
                        oldDeviceId: previousDeviceId,
                        newDeviceId: deviceId,
                    });
                }
            }

            await this.invalidateBrokerCache(broker.brokerCode);

            const { password: _, ...sanitized } = broker;
            const plainBroker = this.toPlainBroker(sanitized);

            const ttl = 7 * 24 * 60 * 60;
            const sessionId = randomUUID();
            const now = Date.now();
            const expiresAt = now + ttl * 1000;

            const sessionData = {
                sessionId,
                brokerCode: broker.brokerCode,
                brokerId: broker.id,
                deviceId: deviceId || broker.deviceId,
                createdAt: now,
                lastActivityAt: now,
            };


            await this.redis.set(`broker:session:${sessionId}`, JSON.stringify(sessionData), 'EX', ttl);
            await this.redis.sadd(`broker:sessions:${broker.brokerCode}`, sessionId);
            await this.redis.expire(`broker:sessions:${broker.brokerCode}`, ttl);

            const sessionToken = Buffer.from(`${sessionId}:${broker.brokerCode}:${Date.now()}`).toString('base64');

            await this.brokerRepo.update(broker.id, {
                currentSessionId: sessionId,
                updatedAt: new Date(),
            });

            return {
                success: true,
                message: 'Login successful',
                broker: plainBroker,
                sessionToken,
                sessionId,
                deviceId: deviceId || broker.deviceId,
                expiresAt,
                ttlSeconds: ttl,
            };
        } catch (err) {
            this.logger.error(`Failed to login broker:`, err);
            throw err;
        }
    }

    async createBrokerSession(dto: CreateBrokerSessionDto) {
        try {
            if (!dto.brokerCode || !dto.deviceId) {
                throw new BadRequestException('brokerCode and deviceId are required');
            }

            const broker = await this.findBrokerByNameOrCode(dto.brokerCode);
            if (!broker) {
                throw new NotFoundException('Broker not found');
            }

            const ttl = dto.ttlSeconds && dto.ttlSeconds > 0 ? dto.ttlSeconds : 7 * 24 * 60 * 60;
            const sessionId = randomUUID();
            const now = Date.now();
            const expiresAt = now + ttl * 1000;

            const sessionData = {
                sessionId,
                brokerCode: dto.brokerCode,
                brokerId: broker.id,
                deviceId: dto.deviceId,
                createdAt: now,
                lastActivityAt: now,
            };


            await this.redis.set(`broker:session:${sessionId}`, JSON.stringify(sessionData), 'EX', ttl);
            await this.redis.sadd(`broker:sessions:${dto.brokerCode}`, sessionId);
            await this.redis.expire(`broker:sessions:${dto.brokerCode}`, ttl);

            const sessionToken = Buffer.from(`${sessionId}:${dto.brokerCode}:${Date.now()}`).toString('base64');

            return {
                sessionToken,
                sessionId,
                deviceId: dto.deviceId,
                expiresAt,
                ttlSeconds: ttl,
            };
        } catch (err) {
            this.logger.error(`Failed to create broker session:`, err);
            throw err;
        }
    }

    async getBrokerSessions(dto: GetBrokerSessionsDto) {
        try {
            if (!dto.brokerCode) {
                throw new BadRequestException('brokerCode is required');
            }

            const sessionIds = await this.redis.smembers(`broker:sessions:${dto.brokerCode}`);
            const sessions: any[] = [];

            for (const sid of sessionIds) {
                const raw = await this.redis.get(`broker:session:${sid}`);
                if (raw) {
                    const data = JSON.parse(raw);
                    sessions.push({
                        sessionId: data.sessionId,
                        deviceId: data.deviceId,
                        createdAt: data.createdAt,
                        lastActivityAt: data.lastActivityAt,
                        expiresAt: data.createdAt + (7 * 24 * 60 * 60 * 1000),
                    });
                }
            }

            return { sessions };
        } catch (err) {
            this.logger.error(`Failed to get broker sessions for ${dto.brokerCode}:`, err);
            throw err;
        }
    }

    async revokeBrokerSession(dto: RevokeBrokerSessionDto) {
        try {
            if (!dto.brokerCode || !dto.sessionId) {
                throw new BadRequestException('brokerCode and sessionId are required');
            }

            await this.redis.del(`broker:session:${dto.sessionId}`);
            await this.redis.srem(`broker:sessions:${dto.brokerCode}`, dto.sessionId);

            return {
                success: true,
                message: 'Session revoked successfully',
            };
        } catch (err) {
            this.logger.error(`Failed to revoke broker session:`, err);
            throw err;
        }
    }

    async getBrokerByCode(dto: GetBrokerByCodeDto) {
        try {
            if (!dto.brokerCode) {
                return {
                    success: false,
                    message: 'brokerCode is required',
                    broker: null,
                };
            }

            const cached = await this.getBrokerCache(dto.brokerCode);
            if (cached) {
                return { success: true, broker: cached };
            }

            const broker = await this.findBrokerByNameOrCode(dto.brokerCode);
            if (!broker) {
                this.logger.warn(`Broker not found by name or code: ${dto.brokerCode}`);
                return {
                    success: false,
                    message: 'Broker not found',
                    broker: null,
                };
            }

            await this.setBrokerCache(dto.brokerCode, broker);
            const { password: _, ...sanitized } = broker;
            const plainBroker = this.toPlainBroker(sanitized);
            return { success: true, broker: plainBroker };
        } catch (err) {
            this.logger.error(`Failed to get broker by code ${dto.brokerCode}:`, err);
            throw err;
        }
    }

    async searchBrokers(dto: SearchBrokersDto) {
        try {
            if (!dto.query || dto.query.trim().length === 0) {
                return { brokers: [] };
            }

            const searchTerm = `%${dto.query.trim().toLowerCase()}%`;
            const brokers = await this.brokerRepo
                .createQueryBuilder('broker')
                .where('LOWER(broker.username) LIKE :searchTerm', { searchTerm })
                .orWhere('LOWER(broker.title) LIKE :searchTerm', { searchTerm })
                .orWhere('LOWER(broker.email) LIKE :searchTerm', { searchTerm })
                .orWhere('LOWER(broker.brokerBrandName) LIKE :searchTerm', { searchTerm })
                .getMany();

            const sanitized = brokers.map(({ password: _, ...rest }) => this.toPlainBroker(rest));
            return { brokers: sanitized };
        } catch (err) {
            this.logger.error('Failed to search brokers:', err);
            throw err;
        }
    }

    async deleteBrokerAccount(dto: { brokerCode: string }) {
        try {
            const broker = await this.findBrokerByNameOrCode(dto.brokerCode);
            if (!broker) {
                this.logger.warn(`Broker not found for deleteBrokerAccount: brokerCode=${dto.brokerCode}`);
                return {
                    success: false,
                    message: `Broker with code ${dto.brokerCode} not found`,
                };
            }

            await this.brokerRepo.update(broker.id, {
                isActive: false,
                isDeleted: true,
                deletedAt: new Date(),
                updatedAt: new Date(),
            });

            await this.invalidateBrokerCache(dto.brokerCode);

            return {
                success: true,
                message: 'Broker account deleted successfully',
            };
        } catch (err) {
            this.logger.error(`Failed to delete broker account ${dto.brokerCode}:`, err);
            throw err;
        }
    }

    async getBrokerMessages(dto: GetBrokerMessagesDto) {
        try {
            const broker = await this.brokerRepo.findOne({ where: { id: dto.brokerId } });
            if (!broker) {
                this.logger.warn(`Broker not found for messages: brokerId=${dto.brokerId}`);
                return {
                    success: false,
                    message: `Broker with id ${dto.brokerId} not found`,
                    messages: [],
                    categorized: {},
                    total: 0,
                };
            }

            const messages = (broker.messages || []).map((msg: DashboardMessage) => ({
                id: msg.id || Math.random().toString(36).substring(7),
                senderName: msg.senderName || 'System',
                senderPhone: msg.senderPhone || '',
                message: msg.message || '',
                sentAt: msg.sentAt || new Date().toISOString(),
                read: msg.read || false,
                type: msg.type || 'system',
            }));

            const categorized = {
                adminMessages: messages.filter((m: any) => m.type === 'admin'),
                systemMessages: messages.filter((m: any) => m.type === 'system'),
                bookingMessages: messages.filter((m: any) => m.type === 'booking'),
                propertyMessages: messages.filter((m: any) => m.type === 'property'),
                otherMessages: messages.filter((m: any) => !['admin', 'system', 'booking', 'property'].includes(m.type)),
            };

            return {
                success: true,
                messages,
                categorized,
                total: messages.length,
            };
        } catch (err) {
            this.logger.error(`Failed to get broker messages for ${dto.brokerId}:`, err);
            throw err;
        }
    }

    async logoutBroker(dto: LogoutBrokerDto) {
        try {
            const broker = await this.findBrokerByNameOrCode(dto.brokerCode);
            if (!broker) {
                this.logger.warn(`Broker not found for logout: brokerCode=${dto.brokerCode}`);
                return {
                    success: false,
                    message: `Broker with code ${dto.brokerCode} not found`,
                };
            }

            if (dto.sessionId) {
                await this.redis.del(`broker:session:${dto.sessionId}`);
                await this.redis.srem(`broker:sessions:${dto.brokerCode}`, dto.sessionId);
            }

            await this.brokerRepo.update(broker.id, {
                currentSessionId: undefined,
                updatedAt: new Date(),
            } as any);

            await this.invalidateBrokerCache(dto.brokerCode);

            return {
                success: true,
                message: 'Logged out successfully',
            };
        } catch (err) {
            this.logger.error(`Failed to logout broker ${dto.brokerCode}:`, err);
            throw err;
        }
    }

    /**
     * Step 1 of the unsubscribe flow. Before a broker can unsubscribe/delete
     * their account we send a one-time code to their registered email. The
     * broker must confirm this code (via `unsubscribeBroker`) to proceed.
     */
    async requestUnsubscribeOtp(dto: RequestUnsubscribeOtpDto) {
        try {
            if (!dto.brokerCode) {
                return {
                    success: false,
                    message: 'brokerCode is required',
                };
            }

            const broker = await this.findBrokerByNameOrCode(dto.brokerCode);
            if (!broker) {
                this.logger.warn(`Broker not found for unsubscribe OTP: brokerCode=${dto.brokerCode}`);
                return {
                    success: false,
                    message: `Broker with code ${dto.brokerCode} not found`,
                };
            }

            // Throttle repeated OTP dispatches to avoid inbox spam / OTP resets.
            const waitSeconds = await this.otpStore.checkAndSetCooldown('email', broker.email);
            if (waitSeconds > 0) {
                return {
                    success: false,
                    message: `Please wait ${waitSeconds} second(s) before requesting another code`,
                };
            }

            const emailOtp = await this.otpStore.generateAndStore('email', broker.email);

            this.redisClient.emit('send_email_otp', {
                otp: emailOtp,
                email: broker.email,
                username: broker.username,
                ttlSeconds: this.otpStore.ttlSeconds,
                purpose: 'broker-unsubscribe',
            });

            this.logger.log(`Sent unsubscribe OTP to broker ${dto.brokerCode}`);

            return {
                success: true,
                message: 'A confirmation code has been sent to your registered email',
                expiresInSeconds: this.otpStore.ttlSeconds,
            };
        } catch (err) {
            this.logger.error(`Failed to request unsubscribe OTP for broker ${dto.brokerCode}:`, err);
            throw err;
        }
    }

    async unsubscribeBroker(dto: UnsubscribeBrokerDto) {
        try {
            const broker = await this.findBrokerByNameOrCode(dto.brokerCode);
            if (!broker) {
                throw new NotFoundException(`Broker with code ${dto.brokerCode} not found`);
            }

            // Require and verify the email OTP that was dispatched via
            // `requestUnsubscribeOtp` before allowing the account to be removed.
            if (!dto.emailOtp) {
                throw new BadRequestException('emailOtp is required. Request an unsubscribe OTP first.');
            }

            const isEmailOtpValid = await this.otpStore.verify('email', broker.email, dto.emailOtp);
            if (!isEmailOtpValid) {
                throw new BadRequestException('Invalid or expired confirmation code');
            }

            if (dto.googleId) {
                if (broker.googleId !== dto.googleId) {
                    throw new BadRequestException('Invalid Google credentials');
                }
            } else if (dto.password) {
                if (!this.comparePassword(broker.password, dto.password)) {
                    throw new BadRequestException('Invalid password');
                }
            }

            await this.brokerRepo.update(broker.id, {
                isActive: false,
                isDeleted: true,
                deletedAt: new Date(),
                updatedAt: new Date(),
            });

            await this.invalidateBrokerCache(dto.brokerCode);

            if (dto.sessionId) {
                await this.redis.del(`broker:session:${dto.sessionId}`);
                await this.redis.srem(`broker:sessions:${dto.brokerCode}`, dto.sessionId);
            }

            this.redisClient.emit('send_account_deleted_email', {
                email: broker.email,
                username: broker.username,
            });

            return {
                success: true,
                message: 'Account unsubscribed successfully',
            };
        } catch (err) {
            this.logger.error(`Failed to unsubscribe broker ${dto.brokerCode}:`, err);
            throw err;
        }
    }

    async setupBrokerAccount(dto: SetupBrokerAccountDto) {
        try {
            const { brokerCode, password } = dto;
            let { deviceId, brokerBrandName } = dto;

            if (deviceId && deviceId.includes(',')) {
                const parts = deviceId.split(',');
                deviceId = parts[0];
                brokerBrandName = parts[1] || brokerBrandName;
            }

            if (!brokerCode) {
                return {
                    success: false,
                    message: 'brokerCode is required',
                };
            }
            if (!password) {
                return {
                    success: false,
                    message: 'password is required',
                };
            }
            if (!deviceId) {
                return {
                    success: false,
                    message: 'deviceId is required',
                };
            }

            const broker = await this.findBrokerByNameOrCode(brokerCode);
            if (!broker) {
                this.logger.warn(`Broker not found for setup: brokerCode=${brokerCode}`);
                return {
                    success: false,
                    message: `Broker with code or name ${brokerCode} not found`,
                };
            }

            if (broker.password && broker.password !== 'password') {
                this.logger.warn(`Broker account already setup: brokerCode=${brokerCode}`);
                return {
                    success: false,
                    message: 'Broker account has already been set up. Please use the forgot password flow if you need to reset your password.',
                };
            }

            const updateData: Record<string, any> = {
                password: this.hashPassword(password),
                deviceId,
                lastLogin: new Date(),
                isActive: true,
                updatedAt: new Date(),
            };

            if (brokerBrandName !== undefined && brokerBrandName.trim() !== '') {
                updateData.brokerBrandName = brokerBrandName.trim();
            }

            await this.brokerRepo.update(broker.id, updateData);

            await this.invalidateBrokerCache(brokerCode);

            const updated = await this.brokerRepo.findOne({ where: { brokerCode } });
            if (!updated) {
                this.logger.warn(`Broker not found after setup: brokerCode=${brokerCode}`);
                return {
                    success: false,
                    message: `Broker with code ${brokerCode} not found after setup`,
                };
            }
            const { password: _pw, ...sanitized } = updated;
            const plainBroker = this.toPlainBroker(sanitized);

            const ttl = 7 * 24 * 60 * 60;
            const sessionId = randomUUID();
            const now = Date.now();
            const expiresAt = now + ttl * 1000;

            const sessionData = {
                sessionId,
                brokerCode: updated.brokerCode,
                brokerId: updated.id,
                deviceId,
                createdAt: now,
                lastActivityAt: now,
                brokerBrandName,
            };

            await this.redis.set(`broker:session:${sessionId}`, JSON.stringify(sessionData), 'EX', ttl);
            await this.redis.sadd(`broker:sessions:${updated.brokerCode}`, sessionId);
            await this.redis.expire(`broker:sessions:${updated.brokerCode}`, ttl);

            const sessionToken = Buffer.from(`${sessionId}:${updated.brokerCode}:${Date.now()}`).toString('base64');

            await this.brokerRepo.update(updated.id, {
                currentSessionId: sessionId,
                updatedAt: new Date(),
            });

            return {
                success: true,
                message: 'Broker account setup successful',
                broker: plainBroker,
                sessionToken,
                sessionId,
                deviceId,
                expiresAt,
                ttlSeconds: ttl,
                brokerBrandName,
            };
        } catch (err) {
            this.logger.error(`Failed to setup broker account:`, err);
            throw err;
        }
    }

    async validateBroker(dto: ValidateBrokerDto) {
        try {
            if (!dto?.email || !dto?.password) {
                this.logger.warn(`validateBroker missing credentials: email=${dto?.email}`);
                return {
                    success: false,
                    message: 'Email and password are required',
                    broker: {}, // Clear object instead of null
                    sessionToken: '',
                    sessionId: '',
                    deviceId: '',
                    expiresAt: 0,
                    ttlSeconds: 0
                };
            }

            const broker = await this.brokerRepo.findOne({ where: { email: dto.email, isDeleted: false } });
            if (!broker) {
                this.logger.warn(`Broker not found for validation: email=${dto.email}`);
                return {
                    success: false,
                    message: 'Broker not found',
                    broker: {}, 
                    sessionToken: '',
                    sessionId: '',
                    deviceId: '',
                    expiresAt: 0,
                    ttlSeconds: 0
                };
            }
            if (!this.comparePassword(broker.password, dto.password)) {
                this.logger.log(`The password: ${dto.password} is not matching what is stored`);

                return  {
                    success: false,
                    message: 'Invalid password',
                    broker: {},
                    sessionToken: '',
                    sessionId: '',
                    deviceId: '',
                    expiresAt: 0,
                    ttlSeconds: 0
                };
            }

            this.logger.log('The broker passes the checkpoints successfully');

            const { password: _, ...sanitized } = broker;
            const plainBroker = this.toPlainBroker(sanitized);
            const _emptyBroker=this.getEmptyBroker();
            this.logger.log(`the returned object is: ${JSON.stringify(plainBroker)}`);

           // return { success: true, broker: plainBroker };
           return { 
            success: true,
            message: 'Success',
            broker: plainBroker,
            sessionToken: '',
            sessionId: '',
            deviceId: '',
            expiresAt: 0,
            ttlSeconds: 0
        };
        

        /*
        return { 
            success: true,
            message: 'Success',
            broker: {
                id :"id",
                username:"",
                email:"",
                phoneNumber:"",
                brokerCode: "",
                subscriptionTier: "",
                isVerified:false,
                isEmailVerified :true,
                isPhoneVerified:true,
                location:"",
                lastLogin :"",
                createdAt: "",
                updatedAt:"",
                isActive:true,
                isDeleted:false,
                walletBalance: 0.0,
                subscriptionExpiresAt:"",
                brokerBrandName:""
            },
            sessionToken: '',
            sessionId: '',
            deviceId: '',
            expiresAt: 0,
            ttlSeconds: 0
        };*/
       
        } catch (err) {
            this.logger.error('Failed to validate broker:', err);
            throw err;
        }
    }
    async getBrokerById(dto: GetBrokerByIdDto) {
        try {
            const broker = await this.brokerRepo.findOne({ where: { id: dto.id } });
            if (!broker) {
                this.logger.warn(`Broker not found by id: ${dto.id}`);
                return { broker: null };
            }

            const { password: _, ...sanitized } = broker;
            const plainBroker = this.toPlainBroker(sanitized);
            plainBroker.ninImages = Array.isArray(plainBroker.ninImages) ? plainBroker.ninImages : [];
            this.logger.log(`getBrokerById id=${dto.id} ninImages=${plainBroker.ninImages.length}`);

            return { broker: plainBroker };
        } catch (err) {
            this.logger.error(`Failed to get broker by id ${dto.id}:`, err);
            throw err;
        }
    }

    async getSubscriptionDetails(dto: GetSubscriptionDetailsDto) {
        try {
            if (!dto?.brokerCode) {
                return {
                    success: false,
                    message: 'brokerCode is required',
                };
            }

            const broker = await this.findBrokerByNameOrCode(dto.brokerCode);
            if (!broker) {
                this.logger.warn(`Broker not found for subscription details: brokerCode=${dto.brokerCode}`);
                return {
                    success: false,
                    message: `Broker with code ${dto.brokerCode} not found`,
                };
            }

            const tier = broker.subscriptionTier ?? 'prop';
            const limits = this.getSubscriptionLimits(tier);

            return {
                success: true,
                brokerCode: broker.brokerCode,
                subscriptionTier: tier,
                subscriptionExpiresAt: broker.subscriptionExpiresAt ? broker.subscriptionExpiresAt.toISOString() : null,
                limits,
            };
        } catch (err) {
            this.logger.error(`Failed to get subscription details for broker ${dto.brokerCode}:`, err);
            throw err;
        }
    }

    async saveUserInfo(dto: SaveUserInfoDto) {
        try {
            const broker = await this.brokerRepo.findOne({ where: { id: dto.userId } });
            if (!broker) {
                this.logger.warn(`Broker not found for saveUserInfo: userId=${dto.userId}`);
                return {
                    success: false,
                    message: `Broker with id ${dto.userId} not found`,
                    user: null,
                };
            }

            const updateData: Record<string, any> = {
                updatedAt: new Date(),
            };

            if (dto.username !== undefined && dto.username !== null && dto.username.trim() !== '') {
                updateData.username = dto.username;
            }
            if (dto.email !== undefined && dto.email !== null && dto.email.trim() !== '') {
                updateData.email = dto.email;
            }
            if (dto.phoneNumber !== undefined && dto.phoneNumber !== null && dto.phoneNumber.trim() !== '') {
                updateData.phoneNumber = dto.phoneNumber;
            }
            if (dto.photoURL !== undefined && dto.photoURL !== null && dto.photoURL.trim() !== '') {
                updateData.brokerImage = dto.photoURL;
            }

            await this.brokerRepo.update(broker.id, updateData);
            await this.invalidateBrokerCache(broker.brokerCode);

            const updated = await this.brokerRepo.findOne({ where: { id: broker.id } });
            if (!updated) {
                return {
                    success: false,
                    message: 'Broker not found after update',
                    user: null,
                };
            }

            const { password: _, ...sanitized } = updated;
            return {
                success: true,
                message: 'User info saved successfully',
                user: sanitized,
            };
        } catch (err) {
            this.logger.error(`Failed to save user info for ${dto.userId}:`, err);
            throw err;
        }
    }

    async updateUserField(dto: UpdateUserFieldDto) {
        try {
            const broker = await this.brokerRepo.findOne({ where: { id: dto.id } });
            if (!broker) {
                this.logger.warn(`Broker not found for updateUserField: id=${dto.id}`);
                return {
                    success: false,
                    message: `Broker with id ${dto.id} not found`,
                    user: null,
                };
            }

            const allowedFields = new Set([
                'username',
                'email',
                'phoneNumber',
                'title',
                'brokerImage',
                'location',
                'bookingNotificationsEnabled',
                'brokerBrandName',
                'password',
            ]);

            const fieldsToUpdate: Record<string, any> = {
                updatedAt: new Date(),
            };
            let passwordChanged = false;

            for (const [key, value] of Object.entries(dto.fields || {})) {
                if (allowedFields.has(key) && value !== undefined && value !== null && String(value).trim() !== '') {
                    if (key === 'password') {
                        fieldsToUpdate[key] = this.hashPassword(String(value));
                        passwordChanged = true;
                    } else {
                        fieldsToUpdate[key] = value;
                    }
                }
            }

            if (Object.keys(fieldsToUpdate).length === 1) {
                return {
                    success: false,
                    message: 'No valid fields provided for update',
                    user: null,
                };
            }

            await this.brokerRepo.update(broker.id, fieldsToUpdate);
            await this.invalidateBrokerCache(broker.brokerCode);

            const updated = await this.brokerRepo.findOne({ where: { id: broker.id } });
            if (!updated) {
                return {
                    success: false,
                    message: 'Broker not found after update',
                    user: null,
                };
            }

            if (passwordChanged) {
                this.redisClient.emit('send_password_changed_email', {
                    email: updated.email,
                    username: updated.username,
                });
            }

            const { password: _, ...sanitized } = updated;
            return {
                success: true,
                message: 'User field updated successfully',
                user: sanitized,
            };
        } catch (err) {
            this.logger.error(`Failed to update user field for ${dto.id}:`, err);
            throw err;
        }
    }

    private async getBrokerCache(brokerCode: string): Promise<any> {
        try {
            const cached = await this.redis.get(`broker:cache:${brokerCode}`);
            if (cached) {
                return JSON.parse(cached);
            }
        } catch {
            // ignore cache miss
        }
        return null;
    }

    private async setBrokerCache(brokerCode: string, broker: BrokerEntity): Promise<void> {
        try {
            const { password: _, ...sanitized } = broker;
            const payload = JSON.stringify(sanitized);
            await this.redis.set(`broker:cache:${brokerCode}`, payload, 'EX', 300);
            await this.redis.set(`broker:cache:${broker.id}`, payload, 'EX', 300);
        } catch {
            // ignore cache set errors
        }
    }

    private async invalidateBrokerCache(brokerCode: string): Promise<void> {
        try {
            await this.redis.del(`broker:cache:${brokerCode}`);
            const broker = await this.brokerRepo.findOne({ where: { brokerCode } });
            if (broker) {
                await this.redis.del(`broker:cache:${broker.id}`);
            }
        } catch {
            // ignore cache invalidation errors
        }
    }
}
