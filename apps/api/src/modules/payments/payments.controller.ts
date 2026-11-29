import { Controller, Post, Body, Headers, Req, HttpCode, HttpStatus, RawBodyRequest } from '@nestjs/common';
import { ApiTags, ApiOperation } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { PaymentsService } from './payments.service';
import { CreateRazorpayOrderDto, VerifyPaymentDto } from './dto/payments.dto';
import { Public } from '../../common/decorators/public.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { IdempotencyService } from '../../common/idempotency/idempotency.service';

@ApiTags('Payments')
@Controller('payments')
export class PaymentsController {
  constructor(
    private readonly paymentsService: PaymentsService,
    private readonly idempotencyService: IdempotencyService,
  ) {}

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @Post('create-order')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Initiate Razorpay transaction order' })
  async createRazorpayOrder(
    @Body() body: CreateRazorpayOrderDto,
    @Headers('x-order-token') orderToken?: string,
    @Headers('authorization') authHeader?: string,
  ) {
    return this.paymentsService.createRazorpayOrder(body.orderId, authHeader, orderToken);
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @Post('verify')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Verify gateway payment signature and commit stock' })
  async verifyPaymentSignature(
    @Body() body: VerifyPaymentDto,
    @Headers('idempotency-key') idempotencyKey?: string,
    @CurrentUser('id') customerId?: string,
  ) {
    return this.idempotencyService.execute({
      key: idempotencyKey,
      route: 'POST:/api/v1/payments/verify',
      principal: customerId ? `user:${customerId}` : 'guest',
      body,
      statusCode: HttpStatus.OK,
      handler: () => this.paymentsService.verifyPaymentSignature(body),
    });
  }

  @Public()
  @Throttle({ default: { limit: 60, ttl: 60000 } })
  @Post(['webhook', 'webhook/razorpay'])
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Idempotent webhook handler for Razorpay payment events' })
  async handleWebhook(
    @Req() req: RawBodyRequest<any>,
    @Headers('x-razorpay-signature') signature?: string,
    @Body() body?: any,
  ) {
    const rawBuffer = req?.rawBody || Buffer.from(JSON.stringify(body || {}));
    return this.paymentsService.processWebhook(signature || '', rawBuffer);
  }
}
