import { IsEmail, IsEnum, IsNotEmpty, IsOptional, IsString } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

export class CreateTicketDto {
  @ApiProperty({ example: 'Kabir Patel' })
  @IsString()
  @IsNotEmpty()
  customerName!: string;

  @ApiProperty({ example: 'customer@example.com' })
  @IsEmail({}, { message: 'A valid customer email is required.' })
  @IsNotEmpty({ message: 'customerEmail is required' })
  customerEmail!: string;

  @ApiProperty({ required: false, example: '+91 9876543210' })
  @IsOptional()
  @IsString()
  customerPhone?: string;

  @ApiProperty({ required: false, example: 'ATV-261126-0001' })
  @IsOptional()
  @IsString()
  orderId?: string;

  @ApiProperty({ required: false, enum: ['PAYMENT', 'DELIVERY', 'PRODUCT', 'GENERAL'] })
  @IsOptional()
  @IsEnum(['PAYMENT', 'DELIVERY', 'PRODUCT', 'GENERAL'])
  category?: 'PAYMENT' | 'DELIVERY' | 'PRODUCT' | 'GENERAL';

  @ApiProperty({ example: 'Delivery delayed' })
  @IsString()
  @IsNotEmpty()
  subject!: string;

  @ApiProperty({ example: 'When can I expect my order to be delivered?' })
  @IsString()
  @IsNotEmpty()
  message!: string;
}
