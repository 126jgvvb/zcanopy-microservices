import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ClientsModule, Transport, type GrpcOptions } from '@nestjs/microservices';
import { join } from 'path';
import { ActivityModule } from '../activity/activity.module';
import { MatchingModule } from '../matching/matching.module';
import { CustomerSearchEntity } from '../entity/customer-search.entity';
import { CustomerRatingEntity } from '../entity/customer-rating.entity';
import { PropertyEntity } from '../entity/property.entity';
import { UserSessionEntity } from '../activity/entity/user-session.entity';
import { DemandGapEntity } from './entity/demand-gap.entity';
import { MatchAlertEntity } from './entity/match-alert.entity';
import { OpportunityAlertEntity } from './entity/opportunity-alert.entity';
import { ScoreAuditService } from './score-audit.service';
import { DemandGapService } from './demand-gap.service';
import { MatchAlertService } from './match-alert.service';
import { OpportunityAlertService } from './opportunity-alert.service';
import { SupplySignalService } from './supply-signal.service';
import { OpportunityJob } from './opportunity.job';
import { OpportunityController } from './opportunity.controller';

const grpcClient = (
  name: string,
  pkg: string,
  urlEnv: string,
  fallbackUrl: string,
  protoFile: string,
): { name: string; useFactory: () => GrpcOptions } => ({
  name,
  useFactory: (): GrpcOptions => ({
    transport: Transport.GRPC,
    options: {
      url: process.env[urlEnv] || fallbackUrl,
      package: pkg,
      protoPath: join(process.cwd(), protoFile),
    },
  }),
});

@Module({
  imports: [
    TypeOrmModule.forFeature([
      CustomerSearchEntity,
      CustomerRatingEntity,
      PropertyEntity,
      UserSessionEntity,
      DemandGapEntity,
      MatchAlertEntity,
      OpportunityAlertEntity,
    ]),
    ActivityModule,
    MatchingModule,
    ClientsModule.registerAsync([
      grpcClient('CUSTOMER_CLIENT', 'customer.v1', 'CUSTOMER_SERVICE_URL', 'localhost:3007', 'apps/customer/src/proto/customer.proto'),
      grpcClient('BROKER_CLIENT', 'broker.v1', 'BROKER_SERVICE_URL', 'localhost:3003', 'apps/broker/src/proto/broker.proto'),
    ]),
  ],
  controllers: [OpportunityController],
  providers: [
    ScoreAuditService,
    DemandGapService,
    MatchAlertService,
    OpportunityAlertService,
    SupplySignalService,
    OpportunityJob,
  ],
  exports: [DemandGapService, OpportunityAlertService, MatchAlertService, ScoreAuditService],
})
export class OpportunityModule {}
