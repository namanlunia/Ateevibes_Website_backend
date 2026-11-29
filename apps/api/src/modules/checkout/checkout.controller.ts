import { Controller, Post, Body, Headers, HttpCode, HttpStatus } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { CheckoutService } from './checkout.service';
import { QuoteCheckoutDto, CreateOrderDto } from './dto/checkout.dto';
import { Public } from '../../common/decorators/public.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { IdempotencyService } from '../../common/idempotency/idempotency.service';

@ApiTags('Checkout & Pricing')
@Controller('checkout')
export class CheckoutController {
  constructor(
    private readonly checkoutService: CheckoutService,
    private readonly idempotencyService: IdempotencyService,
  ) {}

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @Post('quote')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Calculate authoritative prices, discounts, taxes, and shipping' })
  @ApiResponse({ status: 200, description: 'Price breakdown' })
  async calculateQuote(
    @Body() dto: QuoteCheckoutDto,
    @CurrentUser('id') customerId?: string,
    @Headers('authorization') authHeader?: string,
  ) {
    return this.checkoutService.calculateQuote(dto, customerId, authHeader);
  }

  @Public()
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  @Post('create-order')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Atomically reserve stock and create a new checkout order' })
  @ApiResponse({ status: 201, description: 'Order created with active stock reservation' })
  async createOrder(
    @Body() dto: CreateOrderDto,
    @Headers('idempotency-key') idempotencyKey?: string,
    @CurrentUser('id') customerId?: string,
    @Headers('authorization') authHeader?: string,
  ) {
    return this.idempotencyService.execute({
      key: idempotencyKey,
      route: 'POST:/api/v1/checkout/create-order',
      principal: customerId ? `user:${customerId}` : 'guest',
      body: dto,
      statusCode: HttpStatus.CREATED,
      handler: () => this.checkoutService.createOrder(dto, customerId, authHeader),
    });
  }
}
