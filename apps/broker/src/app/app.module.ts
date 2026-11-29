import { Module } from '@nestjs/common';
import { AppController } from './app.controller';
import { BrokerController } from './broker.controller';
import { AppService } from './app.service';
import { BrokerService } from './broker.service';
import { BrokerEntity } from '../entity/broker.entity';
import { PayoutsEntity } from '../entity/payouts.entity';
import { BrokerWalletTransactionEntity } from '../entity/broker-wallet-transaction.entity';
import { BrokerFeedbackEntity } from '../entity/broker-feedback.entity';
import { BrokerFcmTokenEntity } from '../entity/broker-fcm-token.entity';
import { LandlordVerificationEntity } from '../entity/landlord-verification.entity';
import { LandlordRegistryEntity } from '../entity/landlord-registry.entity';
import { LandlordRegistryPhoneEntity } from '../entity/landlord-registry-phone.entity';
import {TypeOrmModule} from "@nestjs/typeorm";
import { ConfigModule, ConfigService } from '@nestjs/config';
import { ClientsModule,Transport } from '@nestjs/microservices';
import { OtpStoreService } from './otp/otp-store.service';
import { redisOtpProvider } from './otp/redis-otp.provider';
import { join, resolve } from 'path';

const _projectRoot = resolve(__dirname, '../..', '..', '..', '..');

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, envFilePath: 'apps/broker/.env' }),
    TypeOrmModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        type: 'postgres',
        host: config.get<string>('DB_HOST') || 'localhost',
        port: parseInt(config.get<string>('DB_PORT') || '5432'),
        username: config.get<string>('DB_USERNAME') || 'postgres',
        password: config.get<string>('DB_PASSWORD') || 'password',
        database: config.get<string>('DB_DATABASE') || 'broker_db',
        entities: [BrokerEntity, PayoutsEntity, BrokerWalletTransactionEntity, BrokerFeedbackEntity, BrokerFcmTokenEntity, LandlordVerificationEntity, LandlordRegistryEntity, LandlordRegistryPhoneEntity],
        extra: {
          max: Number(config.get<string>('DB_POOL_MAX') || '5'),
          idleTimeoutMillis: 30_000,
          connectionTimeoutMillis: 15_000,
        },
        synchronize: config.get<string>('DB_SYNCHRONIZE') !== 'false',
        logging: config.get<string>('DB_LOGGING') === 'true',
      }),
    }),
    TypeOrmModule.forFeature([BrokerEntity, PayoutsEntity, BrokerWalletTransactionEntity, BrokerFeedbackEntity, BrokerFcmTokenEntity, LandlordVerificationEntity, LandlordRegistryEntity, LandlordRegistryPhoneEntity]),
    ClientsModule.registerAsync([
      {
        name: 'REDIS_CLIENT',
        useFactory: () => ({
          transport: Transport.REDIS,
          options: {
            host: process.env.REDIS_HOST || 'localhost',
            port: Number(process.env.REDIS_PORT) || 6379,
            password: process.env.REDIS_PASSWORD || undefined,
            retryAttempts: 10,
            retryDelay: 3000,
          },
        }),
      },
      {
        name: 'PROPERTY_CLIENT',
        useFactory: () => ({
          transport: Transport.GRPC,
          options: {
            url: process.env.PROPERTY_SERVICE_URL || 'localhost:3004',
            package: 'property.v1',
            protoPath: join(process.cwd(), 'apps/property/src/proto/property.proto'),
          },
        }),
      },
      {
        name: 'PAYMENT_CLIENT',
        useFactory: () => ({
          transport: Transport.GRPC,
          options: {
            url: process.env.PAYMENT_SERVICE_URL || 'localhost:3005',
            package: 'payment.v1',
            protoPath: join(process.cwd(), 'apps/payment/src/proto/payment.proto'),
          },
        }),
      },
      {   
        name: 'ADMIN_CLIENT',
        useFactory: () => ({
          transport: Transport.GRPC,
          options: {
            url: process.env.ADMIN_SERVICE_URL || 'localhost:3006',
            package: 'admin.v1',
            protoPath: join(process.cwd(), 'apps/admin/src/proto/admin.proto'),
          },
        }),
      },
    ]),
  ],
  controllers: [AppController,BrokerController],
  providers: [AppService, BrokerService, OtpStoreService, redisOtpProvider],
})
export class AppModule {}