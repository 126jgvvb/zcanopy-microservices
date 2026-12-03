import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { CustomerSearchEntity } from '../entity/customer-search.entity';
import { PropertyEntity } from '../entity/property.entity';
import { RecommendationProfileEntity } from '../matching/entity/recommendation-profile.entity';
import { DeviceIdentityEntity } from './entity/device-identity.entity';
import { PropertyViewEntity } from './entity/property-view.entity';
import { ActivityController } from './activity.controller';
import { ActivityService } from './activity.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      PropertyViewEntity,
      DeviceIdentityEntity,
      CustomerSearchEntity,
      RecommendationProfileEntity,
      PropertyEntity,
    ]),
  ],
  controllers: [ActivityController],
  providers: [ActivityService],
  exports: [ActivityService],
})
export class ActivityModule {}
