import { IsNotEmpty, IsOptional, IsString } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

export class CreateShipmentDto {
  @ApiProperty({ example: 'atv-ord-123' })
  @IsString()
  @IsNotEmpty()
  orderId!: string;

  @ApiProperty({ example: 'Bluedart Express' })
  @IsString()
  @IsNotEmpty()
  courier!: string;

  @ApiProperty({ example: 'BLU-9928192' })
  @IsString()
  @IsNotEmpty()
  trackingNumber!: string;

  @ApiProperty({ required: false, example: '2026-11-30' })
  @IsOptional()
  @IsString()
  estimatedDelivery?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  notes?: string;
}

export class AddShipmentEventDto {
  @ApiProperty({ example: 'IN_TRANSIT' })
  @IsString()
  @IsNotEmpty()
  status!: string;

  @ApiProperty({ required: false, example: 'Mumbai Central Hub' })
  @IsOptional()
  @IsString()
  location?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  notes?: string;
}
