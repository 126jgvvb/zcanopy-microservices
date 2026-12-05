import { MiddlewareConsumer, Module, NestModule, OnModuleInit, Logger } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { ConfigModule } from '@nestjs/config';
import { HttpModule } from '@nestjs/axios';
import { ClientsModule, Transport } from '@nestjs/microservices';
import * as crypto from 'crypto';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { AuthController } from './auth.controller';
import { BrokerController } from './broker.controller';
import { BrokerPublicController } from './broker-public.controller';
import { BrokerSessionController } from './broker-session.controller';
import { PropertyController } from './property.controller';
import { RecommendationController } from './recommendation.controller';
import { PaymentController } from './payment.controller';
import { AdminController } from './admin.controller';
import { AdminRecommendationController } from './admin-recommendation.controller';
import { ActivityController } from './activity.controller';
import { InboxController } from './inbox.controller';
import { CustomerController } from './customer.controller';
import { ListingsController } from './listings.controller';
import { SubscriptionsController } from './subscriptions.controller';
import { BookingsController } from './bookings.controller';
import { PaymentLegacyController } from './payment-legacy.controller';
import { GateWayController } from './gate-way.controller';
import { NotificationController } from './notification.controller';
import { UsersController } from './auth.controller';
import { PublicController } from './public.controller';
import { WebPublicController } from './web-public.controller';
import { WebAuthController } from './web-auth.controller';
import { WebBrokerController } from './web-broker.controller';
import { WebCustomerController } from './web-customer.controller';
import { WebSessionController } from './web-session.controller';
import { UploadController } from './upload.controller';
import { CustomerWebController } from './customer-web.controller';
import { ProxyService } from './proxy.service';
import { JwtAuthGuard } from './jwt-auth.guard';
import { SessionMiddleware } from './session.middleware';
import { RequestContextMiddleware } from './request-context.middleware';
import { SpacesService } from './spaces.service';
import { VideoTranscodeService } from './video-transcode.service';
import { join } from 'path';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, envFilePath: 'apps/api-gateway/.env' }),
    HttpModule,
    JwtModule.register({
      secret: process.env.JWT_SECRET || 'venom@1234',
      signOptions: { expiresIn: '15m' },
    }),
    ClientsModule.registerAsync([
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
        name: 'ADMIN_CLIENT',
        useFactory: () => ({
          transport: Transport.GRPC,
          options: {
            url: process.env.ADMIN_SERVICE_URL || 'localhost:3006',
            package: 'admin.v1',
            protoPath: join(process.cwd(), 'apps/admin/src/proto/admin.proto'),
            maxReceiveMessageSize: 16 * 1024 * 1024,
            maxSendMessageSize: 16 * 1024 * 1024,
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
      {
        name: 'NOTIFICATION_CLIENT',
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
    ]),
  ],
  controllers: [AppController, AuthController, BrokerController, BrokerPublicController, BrokerSessionController, PropertyController, RecommendationController, ActivityController, PaymentController, AdminController, AdminRecommendationController, CustomerController, ListingsController, SubscriptionsController, BookingsController, PaymentLegacyController, GateWayController, NotificationController, UsersController, PublicController, WebPublicController, WebAuthController, WebBrokerController, WebCustomerController, WebSessionController, UploadController, CustomerWebController, InboxController],
  providers: [AppService, ProxyService, JwtAuthGuard, SpacesService, VideoTranscodeService],
})
export class AppModule implements NestModule, OnModuleInit {
  private readonly logger = new Logger(AppModule.name);

  onModuleInit() {
    const secret = process.env.JWT_SECRET || 'zcanopy-secret-key-change-in-production';
    const hash = crypto.createHash('sha256').update(secret).digest('hex').slice(0, 16);
    this.logger.log(`JWT_SECRET configured length=${secret.length}, hash=${hash}, fallback=${!process.env.JWT_SECRET}`);
  }

  configure(consumer: MiddlewareConsumer) {
    consumer.apply(RequestContextMiddleware).forRoutes('*');
    consumer.apply(SessionMiddleware).forRoutes('*');
  }
}