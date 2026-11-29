import { IsString, IsNotEmpty, IsInt, Min, IsEnum, IsOptional } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { InventoryMovementType } from '@ateevibes/shared';

export class AdjustStockDto {
  @ApiProperty({ example: 'variant-uuid' })
  @IsString()
  @IsNotEmpty()
  variantId!: string;

  @ApiProperty({ example: 'M' })
  @IsString()
  @IsNotEmpty()
  size!: string;

  @ApiProperty({ example: 5, description: 'Signed integer quantity change (e.g. +5 or -2)' })
  @IsInt()
  quantityChange!: number;

  @ApiProperty({ enum: InventoryMovementType, example: InventoryMovementType.ADJUSTMENT })
  @IsEnum(InventoryMovementType)
  type!: InventoryMovementType;

  @ApiPropertyOptional({ example: 'Physical stocktake adjustment' })
  @IsOptional()
  @IsString()
  notes?: string;
}

export class ReceiveStockDto {
  @ApiProperty({ example: 'variant-uuid' })
  @IsString()
  @IsNotEmpty()
  variantId!: string;

  @ApiProperty({ example: 'L' })
  @IsString()
  @IsNotEmpty()
  size!: string;

  @ApiProperty({ example: 25 })
  @IsInt()
  @Min(1)
  quantity!: number;

  @ApiPropertyOptional({ example: 'PO-2026-001' })
  @IsOptional()
  @IsString()
  referencePOId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  notes?: string;
}
