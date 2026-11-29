import { IsNotEmpty, IsString } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

export class CreateRazorpayOrderDto {
  @ApiProperty({ example: 'ATV-2026-A1B2C3D4' })
  @IsString()
  @IsNotEmpty()
  orderId!: string;
}

export class VerifyPaymentDto {
  @ApiProperty({ example: 'ATV-2026-A1B2C3D4' })
  @IsString()
  @IsNotEmpty()
  orderId!: string;

  @ApiProperty({ example: 'order_DAFk872Hkd' })
  @IsString()
  @IsNotEmpty()
  razorpayOrderId!: string;

  @ApiProperty({ example: 'pay_9821hdjkh2' })
  @IsString()
  @IsNotEmpty()
  razorpayPaymentId!: string;

  @ApiProperty({ example: 'a1b2c3...' })
  @IsString()
  @IsNotEmpty()
  razorpaySignature!: string;
}
