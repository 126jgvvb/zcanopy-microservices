import { Controller, Logger } from '@nestjs/common';
import { GrpcMethod } from '@nestjs/microservices';
import { ActivityService } from './activity.service';

@Controller()
export class ActivityController {
  private readonly logger = new Logger(ActivityController.name);

  constructor(private readonly activity: ActivityService) {}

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
    return { success: true, updatedSearches: result.updatedSearches, updatedViews: result.updatedViews };
  }
}
