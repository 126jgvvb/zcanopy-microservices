import { Controller, Logger } from '@nestjs/common';
import { GrpcMethod } from '@nestjs/microservices';
import { DemandGapService } from './demand-gap.service';
import { OpportunityAlertService } from './opportunity-alert.service';
import { MatchAlertService } from './match-alert.service';
import { OpportunityJob } from './opportunity.job';
import type { DemandGapEntity } from './entity/demand-gap.entity';
import type { OpportunityAlertEntity } from './entity/opportunity-alert.entity';

function toGap(gap: DemandGapEntity) {
  return {
    id: Number(gap.id),
    areaKey: gap.areaKey,
    areaLabel: gap.areaLabel,
    subCounty: gap.subCounty,
    district: gap.district,
    city: gap.city,
    propertyType: gap.propertyType,
    listingKind: gap.listingKind,
    minPrice: gap.minPrice,
    maxPrice: gap.maxPrice,
    severity: gap.severity,
    searchCount: gap.searchCount,
    deviceCount: gap.deviceCount,
    sessionCount: gap.sessionCount,
    bestScore: gap.bestScore,
    medianScore: gap.medianScore,
    weakRatio: gap.weakRatio,
    demandScore: gap.demandScore,
    sampleQuery: gap.sampleQuery,
    status: gap.status,
    alertCount: gap.alertCount,
    notifiedBrokerCount: gap.notifiedBrokerCount,
    firstSeenAt: new Date(gap.firstSeenAt).toISOString(),
    lastSeenAt: new Date(gap.lastSeenAt).toISOString(),
    alertedAt: gap.alertedAt ? new Date(gap.alertedAt).toISOString() : '',
    updatedAt: gap.updatedAt ? new Date(gap.updatedAt).toISOString() : '',
  };
}

function toAlert(alert: OpportunityAlertEntity) {
  return {
    id: alert.id,
    demandGapId: Number(alert.demandGapId),
    brokerCode: alert.brokerCode,
    brokerName: alert.brokerName,
    severity: alert.severity,
    areaLabel: alert.areaLabel,
    propertyType: alert.propertyType,
    listingKind: alert.listingKind,
    demandCount: alert.demandCount,
    matchingInventoryCount: alert.matchingInventoryCount,
    fitScore: alert.fitScore,
    brokerRating: alert.brokerRating,
    payloadJson: alert.payloadJson,
    status: alert.status,
    attemptCount: alert.attemptCount,
    lastError: alert.lastError,
    createdAt: new Date(alert.createdAt).toISOString(),
    dispatchedAt: alert.dispatchedAt ? new Date(alert.dispatchedAt).toISOString() : '',
  };
}

@Controller()
export class OpportunityController {
  private readonly logger = new Logger(OpportunityController.name);

  constructor(
    private readonly gaps: DemandGapService,
    private readonly opportunities: OpportunityAlertService,
    private readonly matchAlerts: MatchAlertService,
    private readonly job: OpportunityJob,
  ) {}

  @GrpcMethod('PropertyService', 'GetDemandGaps')
  async getDemandGaps(req: { page?: number; limit?: number; status?: string; severity?: string }) {
    const result = await this.gaps.list({ page: req.page, limit: req.limit, status: req.status, severity: req.severity });
    return { gaps: result.gaps.map(toGap), total: result.total, page: result.page, limit: result.limit };
  }

  @GrpcMethod('PropertyService', 'GetOpportunityAlerts')
  async getOpportunityAlerts(req: { page?: number; limit?: number; brokerCode?: string }) {
    const result = await this.opportunities.listAll({
      page: req.page,
      limit: req.limit,
      brokerCode: req.brokerCode,
    });
    return { alerts: result.alerts.map(toAlert), total: result.total, page: result.page, limit: result.limit };
  }

  /** Broker app list: "demand you could serve", aggregate only. */
  @GrpcMethod('PropertyService', 'GetBrokerDemandOpportunities')
  async getBrokerOpportunities(req: { brokerCode?: string; limit?: number }) {
    const rows = await this.opportunities.listForBroker(String(req.brokerCode || ''), Number(req.limit) || 20);
    return { opportunities: rows.map(toAlert), total: rows.length };
  }

  @GrpcMethod('PropertyService', 'GetMatchAlerts')
  async getMatchAlerts(req: { identityKey?: string; page?: number; limit?: number }) {
    const result = await this.matchAlerts.listAlerts({
      identityKey: req.identityKey,
      page: req.page,
      limit: req.limit,
    });
    return {
      alerts: result.alerts.map((alert) => ({
        id: alert.id,
        identityKey: alert.identityKey,
        propertyId: alert.propertyId,
        propertyTitle: alert.propertyTitle,
        imageUrl: alert.imageUrl,
        areaLabel: alert.areaLabel,
        score: alert.score,
        reasonText: alert.reasonText,
        status: alert.status,
        attemptCount: alert.attemptCount,
        lastError: alert.lastError,
        createdAt: new Date(alert.createdAt).toISOString(),
        dispatchedAt: alert.dispatchedAt ? new Date(alert.dispatchedAt).toISOString() : '',
      })),
      total: result.total,
      page: result.page,
      limit: result.limit,
    };
  }

  /** Admin "Run now" button. Force-bypasses the cross-replica lease. */
  @GrpcMethod('PropertyService', 'RunOpportunityPipeline')
  async runPipeline(req: { stage?: string }) {
    this.logger.log(`Opportunity pipeline requested stage=${req.stage || 'all'}`);
    const summary = await this.job.tick({ force: true });
    return { success: true, summaryJson: JSON.stringify(summary) };
  }
}
