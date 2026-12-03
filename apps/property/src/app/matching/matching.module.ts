import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ActivityModule } from '../activity/activity.module';
import { CustomerSearchEntity } from '../entity/customer-search.entity';
import { PropertyEntity } from '../entity/property.entity';
import { MatchingService } from './matching.service';
import { RecommendationProfileEntity } from './entity/recommendation-profile.entity';
import { RecommendationSettingEntity } from './entity/recommendation-setting.entity';
import { RecommendationTemplateEntity } from './entity/recommendation-template.entity';
import { LISTING_CANDIDATES } from './repository/listing-candidates.repository';
import { TypeormListingCandidatesRepository } from './repository/listing-candidates.typeorm';
import { RecommendationSettingsService } from './settings.service';
import { MarketStatsService } from './stats/market-stats.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      PropertyEntity,
      CustomerSearchEntity,
      RecommendationSettingEntity,
      RecommendationTemplateEntity,
      RecommendationProfileEntity,
    ]),
    ActivityModule,
  ],
  providers: [
    MarketStatsService,
    RecommendationSettingsService,
    MatchingService,
    { provide: LISTING_CANDIDATES, useClass: TypeormListingCandidatesRepository },
  ],
  exports: [MatchingService, RecommendationSettingsService, MarketStatsService],
})
export class MatchingModule {}
