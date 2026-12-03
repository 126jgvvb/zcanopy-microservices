import { Controller,Param, Logger, Get, Query, UseGuards, Put, Body, Delete, Post } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
import { ProxyService } from './proxy.service';
import { JwtAuthGuard } from './jwt-auth.guard';

@ApiTags('properties')
@Controller('properties')
@UseGuards(JwtAuthGuard)
@ApiBearerAuth()
export class PropertyController {
  private readonly logger = new Logger(PropertyController.name);

  constructor(private readonly proxyService: ProxyService) {}

  /**
   * The broker app sends lat/lng as top-level numbers, but the property
   * gRPC CreatePropertyRequest carries them inside a `coordinates` message.
   * Map them so the values actually reach the backend.
   */
  private mapCreatePropertyBody(body: any) {
    const payload = body ?? {};
    const lat = payload.lat ?? payload.coordinates?.lat;
    const lng = payload.lng ?? payload.coordinates?.lng;
    const coordinates =
      lat != null && lng != null
        ? { lat: Number(lat), lng: Number(lng) }
        : undefined;
    return { ...payload, lat: coordinates?.lat, lng: coordinates?.lng, coordinates };
  }

  @Get()
  @ApiOperation({ summary: 'Get all properties' })
  async getProperties(@Query() query: any) {
    this.logger.log(`Get properties request: ${JSON.stringify(query)}`);
    const mapped = { ...query };
    if (mapped.hasVideoTour !== undefined) {
      mapped.hasVideoTour = mapped.hasVideoTour === true || mapped.hasVideoTour === 'true';
    }
    return this.proxyService.forwardToProperty('GetProperties', mapped);
  }

  @Get('locations')
  @ApiOperation({ summary: 'Get property locations for map' })
  async getPropertyLocations() {
    this.logger.log('Get property locations request');
    return this.proxyService.forwardToProperty('GetPropertyLocations', {});
  }

  @Get('resolve-location-name')
  @ApiOperation({ summary: 'Resolve sub-county/district from coordinates' })
  async resolveLocationName(@Query('lat') lat: string, @Query('long') long: string) {
    this.logger.log(`Resolve location request for lat=${lat}, lng=${long}`);
    return this.proxyService.forwardToProperty('ResolveLocationName', {
      lat: Number(lat),
      lng: Number(long),
    });
  }

  @Post()
  @ApiOperation({ summary: 'Create property' })
  async createProperty(@Body() body: any) {
    this.logger.log(`Create property request for broker ${body.brokersUniqueCode}`);
    return this.proxyService.forwardToProperty('CreateProperty', this.mapCreatePropertyBody(body));
  }

  @Post('create')
  @ApiOperation({ summary: 'Create property (explicit route)' })
  async createPropertyNamed(@Body() body: any) {
    this.logger.log(`Create property request for broker ${body.brokersUniqueCode}`);
    return this.proxyService.forwardToProperty('CreateProperty', this.mapCreatePropertyBody(body));
  }

  @Get('bookings/:brokerCode')
  @ApiOperation({ summary: 'Get broker bookings' })
  async getBrokerBookings(@Param('brokerCode') brokerCode: string) {
    this.logger.log(`Get broker bookings request for broker ${brokerCode}`);
    return this.proxyService.forwardToProperty('GetBrokerBookings', { brokerCode });
  }

  @Put(':id')
  @ApiOperation({ summary: 'Update property details' })
  async updateProperty(@Param('id') id: string, @Body() body: any) {
    this.logger.log(`Update property request for id ${id}`);
    return this.proxyService.forwardToProperty('UpdateProperty', { id, ...body });
  }

  @Put(':id/availability')
  @ApiOperation({ summary: 'Update property availability' })
  async updatePropertyAvailability(@Param('id') id: string, @Body() body: { isAvailable: boolean }) {
    this.logger.log(`Update property availability request for id ${id}`);
    return this.proxyService.forwardToProperty('UpdateProperty', {
      id,
      isAvailable: body.isAvailable,
    });
  }

  @Post(':id')
  @ApiOperation({ summary: 'Update property details (POST alias for broker app)' })
  async updatePropertyPost(@Param('id') id: string, @Body() body: any) {
    this.logger.log(`Update property POST request for id ${id}`);
    return this.proxyService.forwardToProperty('UpdateProperty', { id, ...body });
  }

  @Post(':id/update')
  @ApiOperation({ summary: 'Update property details (explicit POST route)' })
  async updatePropertyNamed(@Param('id') id: string, @Body() body: any) {
    this.logger.log(`Update property POST request for id ${id}`);
    return this.proxyService.forwardToProperty('UpdateProperty', { id, ...body });
  }

  @Delete(':id')
  @ApiOperation({ summary: 'Delete property' })
  async deleteProperty(@Param('id') id: string) {
    this.logger.log(`Delete property request for id ${id}`);
    return this.proxyService.forwardToProperty('DeleteProperty', { id });
  }

  @Delete('broker/:brokerCode')
  @ApiOperation({ summary: 'Delete all properties for a broker' })
  async deletePropertiesByBroker(@Param('brokerCode') brokerCode: string) {
    this.logger.log(`Delete properties for broker ${brokerCode}`);
    return this.proxyService.forwardToProperty('DeletePropertiesByBrokerCode', { brokerCode });
  }

  @Post(':id/delete')
  @ApiOperation({ summary: 'Delete property (POST alias)' })
  async deletePropertyPost(@Param('id') id: string) {
    this.logger.log(`Delete property POST request for id ${id}`);
    return this.proxyService.forwardToProperty('DeleteProperty', { id });
  }
}
