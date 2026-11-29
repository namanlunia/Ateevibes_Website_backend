import { Controller, Get, Post, Put, Param, Body, Headers, UseGuards } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
import { ShipmentsService } from './shipments.service';
import { CreateShipmentDto, AddShipmentEventDto } from './dto/create-shipment.dto';
import { Public } from '../../common/decorators/public.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { Role } from '@ateevibes/shared';
import { IdempotencyService } from '../../common/idempotency/idempotency.service';

@ApiTags('Shipments & Tracking')
@Controller('shipments')
export class ShipmentsController {
  constructor(
    private readonly shipmentsService: ShipmentsService,
    private readonly idempotencyService: IdempotencyService,
  ) {}

  @Public()
  @Get('track/:trackingNumber')
  @ApiOperation({ summary: 'Public shipment tracking lookup' })
  async track(@Param('trackingNumber') trackingNumber: string) {
    return this.shipmentsService.track(trackingNumber);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.OWNER, Role.ADMIN, Role.FULFILMENT_STAFF)
  @Post()
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Create shipment record with AWB tracking number' })
  async createShipment(
    @Body() body: CreateShipmentDto,
    @CurrentUser('id') actorId?: string,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    return this.idempotencyService.execute({
      key: idempotencyKey,
      route: 'POST:/api/v1/shipments',
      principal: `user:${actorId || 'staff'}`,
      body,
      statusCode: 201,
      handler: () => this.shipmentsService.createShipment(body),
    });
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.OWNER, Role.ADMIN, Role.FULFILMENT_STAFF)
  @Put(':id/events')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Add carrier delivery milestone event' })
  async addEvent(
    @Param('id') id: string,
    @Body() body: AddShipmentEventDto,
  ) {
    return this.shipmentsService.addEvent(id, body);
  }
}
