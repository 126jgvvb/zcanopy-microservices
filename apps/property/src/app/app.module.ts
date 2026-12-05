import { Module } from '@nestjs/common';
import { HttpModule } from '@nestjs/axios';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { ClientsModule, Transport } from '@nestjs/microservices';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { PropertyController } from './property.controller';
import { PropertyService } from './property.service';
import { PropertyEntity } from './entity/property.entity';
import { CustomerSearchEntity } from './entity/customer-search.entity';
import { CustomerPropertyAccessEntity } from './entity/customer-property-access.entity';
import { CustomerFavoriteEntity } from './entity/customer-favorite.entity';
import { CustomerCommentEntity } from './entity/customer-comment.entity';
import { CustomerRatingEntity } from './entity/customer-rating.entity';
import { DeviceIdentityEntity } from './activity/entity/device-identity.entity';
import { FunnelEventEntity } from './activity/entity/funnel-event.entity';
import { UserSessionEntity } from './activity/entity/user-session.entity';
import { PropertyViewEntity } from './activity/entity/property-view.entity';
import { DemandGapEntity } from './opportunity/entity/demand-gap.entity';
import { MatchAlertEntity } from './opportunity/entity/match-alert.entity';
import { OpportunityAlertEntity } from './opportunity/entity/opportunity-alert.entity';
import { RecommendationProfileEntity } from './matching/entity/recommendation-profile.entity';
import { RecommendationSettingEntity } from './matching/entity/recommendation-setting.entity';
import { RecommendationTemplateEntity } from './matching/entity/recommendation-template.entity';
import { ActivityModule } from './activity/activity.module';
import { MatchingController } from './matching/matching.controller';
import { MatchingModule } from './matching/matching.module';
import { OpportunityModule } from './opportunity/opportunity.module';
import { join } from 'path';

@Module({
  imports: [
    HttpModule,
    ActivityModule,
    MatchingModule,
    OpportunityModule,
    ConfigModule.forRoot({ isGlobal: true, envFilePath: 'apps/property/.env' }),
    TypeOrmModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => {
        const host = config.get<string>('DB_HOST') || 'localhost';
        return {
          type: 'postgres' as const,
          host,
          port: parseInt(config.get<string>('DB_PORT') || '5432'),
          username: config.get<string>('DB_USERNAME') || 'rental',
          password: config.get<string>('DB_PASSWORD') || 'rental123',
          database: config.get<string>('DB_DATABASE') || 'rentaldb',
          extra: {
            max: Number(config.get<string>('DB_POOL_MAX') || '5'),
            idleTimeoutMillis: 30_000,
            connectionTimeoutMillis: 15_000,
          },
          entities: [
            PropertyEntity,
            CustomerSearchEntity,
            CustomerPropertyAccessEntity,
            CustomerFavoriteEntity,
            CustomerCommentEntity,
            CustomerRatingEntity,
            DeviceIdentityEntity,
            PropertyViewEntity,
            RecommendationProfileEntity,
            RecommendationSettingEntity,
            RecommendationTemplateEntity,
            UserSessionEntity,
            FunnelEventEntity,
            DemandGapEntity,
            MatchAlertEntity,
            OpportunityAlertEntity,
          ],
          // synchronize introspects the whole schema on every boot and issues
          // DDL itself. That is slow, memory-hungry on a large schema, and can
          // silently alter columns. Keep it opt-out via env so it can be
          // turned off without a code deploy once migrations exist.
          synchronize: config.get<string>('DB_SYNCHRONIZE') !== 'false',
          logging: config.get<string>('DB_LOGGING') === 'true',
        };
      },
    }),
    TypeOrmModule.forFeature([
      PropertyEntity,
      CustomerSearchEntity,
      CustomerPropertyAccessEntity,
      CustomerFavoriteEntity,
      CustomerCommentEntity,
      CustomerRatingEntity,
      DeviceIdentityEntity,
      PropertyViewEntity,
      RecommendationProfileEntity,
      RecommendationSettingEntity,
      RecommendationTemplateEntity,
      UserSessionEntity,
      FunnelEventEntity,
    ]),
    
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
  ]),
  ],
  controllers: [AppController, PropertyController, MatchingController],
  providers: [AppService, PropertyService],
})
export class AppModule {}
