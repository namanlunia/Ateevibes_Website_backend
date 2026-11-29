import { Controller, Get, Post, Body, Query, Headers, UseGuards } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
import { InventoryService } from './inventory.service';
import { AdjustStockDto, ReceiveStockDto } from './dto/inventory.dto';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Role } from '@ateevibes/shared';
import { IdempotencyService } from '../../common/idempotency/idempotency.service';

@ApiTags('Inventory Management')
@Controller('admin/inventory')
@UseGuards(JwtAuthGuard, RolesGuard)
@ApiBearerAuth()
export class InventoryController {
  constructor(
    private readonly inventoryService: InventoryService,
    private readonly idempotencyService: IdempotencyService,
  ) {}

  @Roles(Role.OWNER, Role.ADMIN, Role.INVENTORY_MANAGER, Role.PRODUCT_MANAGER, Role.ANALYST)
  @Get()
  @ApiOperation({ summary: 'List variant inventory levels with available-to-sell, on-hand, and low-stock indicators' })
  async getInventoryLevels(
    @Query('search') search?: string,
    @Query('lowStockOnly') lowStockOnly?: string,
    @Query('page') page = 1,
    @Query('limit') limit = 20,
  ) {
    return this.inventoryService.getInventoryLevels({
      search,
      lowStockOnly: lowStockOnly === 'true',
      page: Number(page) || 1,
      limit: Number(limit) || 20,
    });
  }

  @Roles(Role.OWNER, Role.ADMIN, Role.INVENTORY_MANAGER, Role.ANALYST)
  @Get('movements')
  @ApiOperation({ summary: 'Audit history of all stock movements and reservations' })
  async getMovements(@Query('limit') limit = 50) {
    return this.inventoryService.getMovements(Number(limit) || 50);
  }

  @Roles(Role.OWNER, Role.ADMIN, Role.INVENTORY_MANAGER)
  @Post('adjust')
  @ApiOperation({ summary: 'Make manual stock adjustment with required reason' })
  async adjustStock(
    @Body() dto: AdjustStockDto,
    @CurrentUser('id') actorId: string,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    return this.idempotencyService.execute({
      key: idempotencyKey,
      route: 'POST:/api/v1/admin/inventory/adjust',
      principal: `user:${actorId || 'staff'}`,
      body: dto,
      statusCode: 201,
      handler: () => this.inventoryService.adjustStock(dto, actorId),
    });
  }

  @Roles(Role.OWNER, Role.ADMIN, Role.INVENTORY_MANAGER)
  @Post('receive')
  @ApiOperation({ summary: 'Receive incoming stock shipment from purchase orders' })
  async receiveStock(
    @Body() dto: ReceiveStockDto,
    @CurrentUser('id') actorId: string,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    return this.idempotencyService.execute({
      key: idempotencyKey,
      route: 'POST:/api/v1/admin/inventory/receive',
      principal: `user:${actorId || 'staff'}`,
      body: dto,
      statusCode: 201,
      handler: () => this.inventoryService.receiveStock(dto, actorId),
    });
  }
}
