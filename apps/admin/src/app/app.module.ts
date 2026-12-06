import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { HttpModule } from '@nestjs/axios';
import { ClientsModule, Transport } from '@nestjs/microservices';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { AdminController } from './admin.controller';
import { AdminService, REDIS_CLIENT_PROVIDER } from './admin.service';
import { DashaordEntity } from '../entity/dashboard.entity';
import { AdminEntity } from '../entity/admin.entity';
import { InvitationCodeEntity } from '../entity/invitation-code.entity';
import { LogEntity } from '../entity/log.entity';
import { AdminMessageEntity } from '../entity/admin-message.entity';
import { TierPriceEntity } from '../entity/tier-price.entity';
import { NotificationBroadcastEntity } from '../entity/notification-broadcast.entity';
import { NotificationRecipientEntity } from '../entity/notification-recipient.entity';
import { BroadcastService } from './broadcast.service';
import { join } from 'path';
import Redis from 'ioredis';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, envFilePath: 'apps/admin/.env' }),
    TypeOrmModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        type: 'postgres',
        host: config.get<string>('DB_HOST') || 'localhost',
        port: parseInt(config.get<string>('DB_PORT') || '5432'),
        username: config.get<string>('DB_USERNAME') || 'postgres',
        password: config.get<string>('DB_PASSWORD') || 'password',
        database: config.get<string>('DB_DATABASE') || 'admin_db',
        entities: [DashaordEntity, AdminEntity, InvitationCodeEntity, LogEntity, AdminMessageEntity, TierPriceEntity, NotificationBroadcastEntity, NotificationRecipientEntity],
        extra: {
          max: Number(config.get<string>('DB_POOL_MAX') || '5'),
          idleTimeoutMillis: 30_000,
          connectionTimeoutMillis: 15_000,
        },
        synchronize: config.get<string>('DB_SYNCHRONIZE') !== 'false',
        logging: config.get<string>('DB_LOGGING') === 'true',
      }),
    }),
    TypeOrmModule.forFeature([DashaordEntity, AdminEntity, InvitationCodeEntity, LogEntity, AdminMessageEntity, TierPriceEntity, NotificationBroadcastEntity, NotificationRecipientEntity]),
    HttpModule,
    ClientsModule.registerAsync([
      {
        name: 'REDIS_CLIENT',
        useFactory: () => ({
          transport: Transport.REDIS,
          options: {
            host: process.env.REDIS_HOST || 'localhost',
            port: Number(process.env.REDIS_PORT) || 6379,
            password: process.env.REDIS_PASSWORD || undefined,
            db: Number(process.env.REDIS_DB) || 0,
            connectTimeout: 10000,
            retryStrategy: (times) => Math.min(times * 500, 5000),
            maxRetriesPerRequest: 10,
            reconnectOnFailedAttempt: true,
            keepAlive: 60,
          },
        }),
      },
      {
        name: 'BROKER_CLIENT',
        useFactory: () => ({
          transport: Transport.GRPC,
          options: {
            url: process.env.BROKER_SERVICE_URL || 'localhost:3003',
            package: 'broker.v1',
            protoPath: join(process.cwd(), 'apps/broker/src/proto/broker.proto'),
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
            maxReceiveMessageSize: 16 * 1024 * 1024,
            maxSendMessageSize: 16 * 1024 * 1024,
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
        name: 'AUTH_CLIENT',
        useFactory: () => ({
          transport: Transport.GRPC,
          options: {
             url: process.env.AUTH_SERVICE_URL || 'localhost:3002',
            package: 'auth.v1',
            protoPath: join(process.cwd(), 'apps/auth-server/src/proto/auth.proto'),
          },
        }),
      },
      {
        name: 'CUSTOMER_CLIENT',
        useFactory: () => ({
          transport: Transport.GRPC,
          options: {
            url: process.env.CUSTOMER_SERVICE_URL || 'localhost:3007',
            package: 'customer.v1',
            protoPath: join(process.cwd(), 'apps/customer/src/proto/customer.proto'),
          },
        }),
      },
    ]),
  ],
  controllers: [AppController, AdminController],
  providers: [
    AppService,
    AdminService,
    BroadcastService,
    {
      provide: REDIS_CLIENT_PROVIDER,
      useFactory: () =>
        new Redis({
          host: process.env.REDIS_HOST || 'localhost',
          port: Number(process.env.REDIS_PORT) || 6379,
          password: process.env.REDIS_PASSWORD || undefined,
          db: Number(process.env.REDIS_DB) || 0,
          connectTimeout: 10000,
          retryStrategy: (times) => Math.min(times * 500, 5000),
          maxRetriesPerRequest: 10,
          reconnectOnFailedAttempt: true,
          keepAlive: 60,
        }),
    },
  ],
})
export class AppModule {}