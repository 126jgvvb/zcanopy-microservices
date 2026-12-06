import { Controller, Logger } from '@nestjs/common';
import { GrpcMethod } from '@nestjs/microservices';
import { ActivityService } from './activity.service';
import { SessionService } from './session.service';
import type { FunnelEventInput } from './session.service';

function toEvents(raw: unknown): FunnelEventInput[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item) => item && typeof item === 'object')
    .map((item) => {
      const event = item as Record<string, unknown>;
      return {
        stage: String(event.stage ?? ''),
        propertyId: event.propertyId == null ? null : String(event.propertyId),
        searchId: event.searchId == null ? null : Number(event.searchId),
        score: event.score == null ? null : Number(event.score),
        rank: event.rank == null ? null : Number(event.rank),
        metadata:
          event.metadataJson && typeof event.metadataJson === 'string'
            ? (() => {
                try {
                  return JSON.parse(event.metadataJson as string) as Record<string, unknown>;
                } catch {
                  return null;
                }
              })()
            : ((event.metadata as Record<string, unknown>) ?? null),
      };
    });
}

@Controller()
export class ActivityController {
  private readonly logger = new Logger(ActivityController.name);

  constructor(
    private readonly activity: ActivityService,
    private readonly sessions: SessionService,
  ) {}

  @GrpcMethod('PropertyService', 'RecordPropertyView')
  async recordPropertyView(req: {
    propertyId?: string;
    deviceId?: string;
    customerId?: string;
    source?: string;
  }) {
    this.logger.log(`record-property-view property=${req.propertyId} device=${req.deviceId} customer=${req.customerId}`);
    return this.activity.recordView({
      propertyId: req.propertyId || '',
      deviceId: req.deviceId || null,
      customerId: req.customerId || null,
      source: req.source || 'details',
    });
  }

  @GrpcMethod('PropertyService', 'GetActivityHistory')
  async getHistory(req: { deviceId?: string; customerId?: string; limit?: number; kind?: string }) {
    const limit = Math.max(1, Math.min(50, Number(req.limit) || 12));
    const kind = String(req.kind || 'all').toLowerCase();
    const deviceId = req.deviceId || null;
    const customerId = req.customerId || null;

    const views = kind === 'searches' ? [] : await this.activity.getRecentViews(deviceId, customerId, limit);
    const searches = kind === 'views' ? [] : await this.activity.getRecentSearches(deviceId, customerId, limit);

    return {
      views: views.map((view) => ({
        id: view.id,
        propertyId: view.propertyId,
        title: view.title,
        propertyType: view.propertyType,
        listingKind: view.listingKind,
        location: view.location,
        subCounty: view.subCounty || '',
        district: view.district || '',
        lat: view.lat ?? 0,
        lng: view.lng ?? 0,
        bedrooms: view.bedrooms ?? 0,
        bathrooms: view.bathrooms ?? 0,
        measurement: view.measurement || '',
        areaSqm: view.areaSqm ?? 0,
        price: view.price ?? 0,
        createdAt: view.createdAt.toISOString(),
      })),
      searches: searches.map((search) => ({
        id: String(search.id),
        query: search.query,
        location: search.location,
        radius: search.radius,
        propertyType: search.propertyType,
        listingKind: search.listingKind || 'rent',
        hasVideoTour: Boolean(search.hasVideoTour),
        filters: search.filtersJson || '',
        resultCount: search.resultCount,
        minPrice: search.minPrice,
        maxPrice: search.maxPrice,
        subCounty: search.subCounty,
        district: search.district,
        createdAt: search.createdAt.toISOString(),
      })),
      total: views.length + searches.length,
    };
  }

  @GrpcMethod('PropertyService', 'LinkDeviceToCustomer')
  async linkDevice(req: { deviceId?: string; customerId?: string }) {
    const result = await this.activity.linkDeviceToCustomer(req.deviceId || '', req.customerId || '');
    return {
      success: true,
      updatedSearches: result.updatedSearches,
      updatedViews: result.updatedViews,
      updatedSessions: result.updatedSessions,
    };
  }

  /**
   * Batched funnel ingest. The mobile app buffers a session's events and posts
   * them in one request, so tracking adds at most one round trip per visit
   * instead of one per tap.
   */
  @GrpcMethod('PropertyService', 'RecordFunnelEvents')
  async recordFunnelEvents(req: {
    deviceId?: string;
    customerId?: string;
    city?: string;
    area?: string;
    templateKey?: string;
    intentJson?: string;
    eventsJson?: string;
  }) {
    let intent: Record<string, unknown> | null = null;
    if (req.intentJson) {
      try {
        const parsed = JSON.parse(req.intentJson) as unknown;
        intent = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
      } catch {
        intent = null;
      }
    }

    let events = toEvents([]);
    if (req.eventsJson) {
      try {
        events = toEvents(JSON.parse(req.eventsJson));
      } catch {
        events = [];
      }
    }

    const result = await this.sessions.recordEvents({
      deviceId: req.deviceId || null,
      customerId: req.customerId || null,
      city: req.city || null,
      area: req.area || null,
      templateKey: req.templateKey || null,
      intent,
      events,
    });
    this.logger.log(`funnel-events device=${req.deviceId || ''} customer=${req.customerId || ''} recorded=${result.recorded} stage=${result.stageReached}`);
    return { success: true, sessionId: result.sessionId, recorded: result.recorded, stageReached: result.stageReached };
  }

  @GrpcMethod('PropertyService', 'MarkSessionConverted')
  async markSessionConverted(req: { deviceId?: string; customerId?: string; propertyId?: string }) {
    const result = await this.sessions.markConverted({
      deviceId: req.deviceId || null,
      customerId: req.customerId || null,
      propertyId: req.propertyId || null,
    });
    return { success: true, sessionId: result.sessionId ?? '' };
  }

  @GrpcMethod('PropertyService', 'GetSessionFunnel')
  async getSessionFunnel(req: { sessionId?: string }) {
    const { session, events } = await this.sessions.getFunnel(req.sessionId || '');
    return {
      session: session
        ? {
            id: session.id,
            deviceId: session.deviceId || '',
            customerId: session.customerId || '',
            templateKey: session.templateKey,
            city: session.city,
            area: session.area,
            stageReached: session.stageReached,
            searchCount: session.searchCount,
            clickCount: session.clickCount,
            viewCount: session.viewCount,
            contactCount: session.contactCount,
            converted: session.converted,
            bookingPropertyId: session.bookingPropertyId || '',
            intentJson: session.intentJson,
            startedAt: new Date(session.startedAt).toISOString(),
            lastSeenAt: new Date(session.lastSeenAt).toISOString(),
            endedAt: session.endedAt ? new Date(session.endedAt).toISOString() : '',
          }
        : null,
      events: events.map((event) => ({
        id: event.id,
        stage: event.stage,
        propertyId: event.propertyId || '',
        searchId: event.searchId ?? 0,
        score: event.score ?? 0,
        rank: event.rank ?? 0,
        metadataJson: event.metadataJson,
        createdAt: new Date(event.createdAt).toISOString(),
      })),
    };
  }

  @GrpcMethod('PropertyService', 'ListUserSessions')
  async listUserSessions(req: {
    page?: number;
    limit?: number;
    deviceId?: string;
    customerId?: string;
    stage?: string;
    converted?: boolean;
    hasConverted?: boolean;
  }) {
    const result = await this.sessions.listSessions({
      page: req.page,
      limit: req.limit,
      deviceId: req.deviceId,
      customerId: req.customerId,
      stage: req.stage,
      converted: req.hasConverted ? req.converted : null,
    });
    return {
      sessions: result.sessions.map((session) => ({
        id: session.id,
        deviceId: session.deviceId || '',
        customerId: session.customerId || '',
        templateKey: session.templateKey,
        city: session.city,
        area: session.area,
        stageReached: session.stageReached,
        searchCount: session.searchCount,
        clickCount: session.clickCount,
        viewCount: session.viewCount,
        contactCount: session.contactCount,
        converted: session.converted,
        bookingPropertyId: session.bookingPropertyId || '',
        intentJson: session.intentJson,
        startedAt: new Date(session.startedAt).toISOString(),
        lastSeenAt: new Date(session.lastSeenAt).toISOString(),
        endedAt: session.endedAt ? new Date(session.endedAt).toISOString() : '',
      })),
      total: result.total,
      page: result.page,
      limit: result.limit,
    };
  }

  @GrpcMethod('PropertyService', 'GetFunnelSummary')
  async getFunnelSummary(req: { withinDays?: number }) {
    const withinDays = Math.max(1, Math.min(180, Number(req.withinDays) || 30));
    const counts = await this.sessions.getFunnelSummary({ withinDays });
    return {
      withinDays,
      stages: Object.entries(counts).map(([stage, sessions]) => ({ stage, sessions })),
    };
  }

  /** Device rollups for the admin customer list (batched, one query set). */
  @GrpcMethod('PropertyService', 'GetCustomerDeviceSummaries')
  async getDeviceSummaries(req: { customerIdsJson?: string; customerIds?: string[] }) {
    let ids: string[] = Array.isArray(req.customerIds) ? req.customerIds.map(String) : [];
    if (!ids.length && req.customerIdsJson) {
      try {
        const parsed = JSON.parse(req.customerIdsJson) as unknown;
        ids = Array.isArray(parsed) ? parsed.map(String) : [];
      } catch {
        ids = [];
      }
    }

    const summaries = await this.activity.getDeviceSummaries(ids);
    return {
      summaries: summaries.map((item) => ({
        customerId: item.customerId,
        deviceIdsJson: JSON.stringify(item.deviceIds),
        linkedDeviceCount: item.linkedDeviceCount,
        sessionCount: item.sessionCount,
        searchCount: item.searchCount,
        viewCount: item.viewCount,
        convertedSessions: item.convertedSessions,
        lastSeenAt: item.lastSeenAt ? new Date(item.lastSeenAt).toISOString() : '',
      })),
    };
  }

  /** Full activity + device tree for one customer. */
  @GrpcMethod('PropertyService', 'GetCustomerActivityGraph')
  async getActivityGraph(req: { customerId?: string; perSection?: number; includeEvents?: boolean }) {
    const graph = await this.activity.getActivityGraph(req.customerId || '', {
      perSection: req.perSection,
      includeEvents: req.includeEvents !== false,
    });

    return {
      customerId: req.customerId || '',
      totalsJson: JSON.stringify(graph.totals),
      devices: graph.devices.map((device) => ({
        deviceId: device.deviceId,
        firstSeenAt: device.firstSeenAt ? new Date(device.firstSeenAt).toISOString() : '',
        lastSeenAt: device.lastSeenAt ? new Date(device.lastSeenAt).toISOString() : '',
        linkedAt: device.linkedAt ? new Date(device.linkedAt).toISOString() : '',
        templateKey: device.templateKey,
        sessionCount: device.sessionCount,
        searchCount: device.searchCount,
        viewCount: device.viewCount,
        eventCount: device.eventCount,
        convertedSessions: device.convertedSessions,
        stagesJson: JSON.stringify(device.stages),
        hasPush: device.hasPush,
      })),
      sessions: graph.sessions.map((session) => ({
        id: session.id,
        deviceId: session.deviceId || '',
        customerId: session.customerId || '',
        templateKey: session.templateKey,
        city: session.city,
        area: session.area,
        stageReached: session.stageReached,
        searchCount: session.searchCount,
        clickCount: session.clickCount,
        viewCount: session.viewCount,
        contactCount: session.contactCount,
        converted: session.converted,
        bookingPropertyId: session.bookingPropertyId || '',
        intentJson: session.intentJson,
        startedAt: new Date(session.startedAt).toISOString(),
        lastSeenAt: new Date(session.lastSeenAt).toISOString(),
        endedAt: session.endedAt ? new Date(session.endedAt).toISOString() : '',
      })),
      searches: graph.searches.map((search) => ({
        id: String(search.id),
        deviceId: search.deviceId || '',
        sessionId: search.sessionId || '',
        query: search.query,
        location: search.location,
        propertyType: search.propertyType,
        listingKind: search.listingKind || 'rent',
        subCounty: search.subCounty || '',
        district: search.district || '',
        minPrice: search.minPrice || 0,
        maxPrice: search.maxPrice || 0,
        resultCount: search.resultCount || 0,
        bestScore: search.bestScore || 0,
        weakRatio: search.weakRatio || 0,
        gapSeverity: search.gapSeverity || '',
        createdAt: new Date(search.createdAt).toISOString(),
      })),
      views: graph.views.map((view) => ({
        id: view.id,
        deviceId: view.deviceId || '',
        propertyId: view.propertyId,
        title: view.title,
        propertyType: view.propertyType,
        listingKind: view.listingKind || 'rent',
        location: view.location,
        subCounty: view.subCounty || '',
        district: view.district || '',
        price: view.price ?? 0,
        source: view.source || '',
        createdAt: new Date(view.createdAt).toISOString(),
      })),
      events: graph.events.map((event) => ({
        id: event.id,
        sessionId: event.sessionId || '',
        deviceId: event.deviceId || '',
        stage: event.stage,
        propertyId: event.propertyId || '',
        searchId: event.searchId ?? 0,
        score: event.score ?? 0,
        rank: event.rank ?? 0,
        metadataJson: event.metadataJson,
        createdAt: new Date(event.createdAt).toISOString(),
      })),
    };
  }
}
