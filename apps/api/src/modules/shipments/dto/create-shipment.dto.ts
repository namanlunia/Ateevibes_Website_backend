import { IsIn, IsNotEmpty, IsOptional, IsString } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

export const ALLOWED_SHIPMENT_EVENT_STATUSES = [
  'DISPATCHED',
  'SHIPPED',
  'IN_TRANSIT',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
] as const;

export type ShipmentEventStatus = (typeof ALLOWED_SHIPMENT_EVENT_STATUSES)[number];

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
  @ApiProperty({ enum: ALLOWED_SHIPMENT_EVENT_STATUSES, example: 'IN_TRANSIT' })
  @IsIn(ALLOWED_SHIPMENT_EVENT_STATUSES, {
    message: `Shipment status must be one of: ${ALLOWED_SHIPMENT_EVENT_STATUSES.join(', ')}`,
  })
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
