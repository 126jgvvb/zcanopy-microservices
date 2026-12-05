import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { CustomerSearchEntity } from '../entity/customer-search.entity';
import { PropertyEntity } from '../entity/property.entity';
import { RecommendationProfileEntity } from '../matching/entity/recommendation-profile.entity';
import { DeviceIdentityEntity } from './entity/device-identity.entity';
import { FunnelEventEntity } from './entity/funnel-event.entity';
import { PropertyViewEntity } from './entity/property-view.entity';
import { UserSessionEntity } from './entity/user-session.entity';
import { ActivityController } from './activity.controller';
import { ActivityService } from './activity.service';
import { SessionService } from './session.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      PropertyViewEntity,
      DeviceIdentityEntity,
      CustomerSearchEntity,
      RecommendationProfileEntity,
      PropertyEntity,
      UserSessionEntity,
      FunnelEventEntity,
    ]),
  ],
  controllers: [ActivityController],
  providers: [ActivityService, SessionService],
  exports: [ActivityService, SessionService],
})
export class ActivityModule {}
