import { IsBoolean, IsEmail, IsIn, IsNotEmpty, IsOptional, IsString, MinLength } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';
import { Role } from '@ateevibes/shared';

export const ASSIGNABLE_STAFF_ROLES = [
  Role.ADMIN,
  Role.PRODUCT_MANAGER,
  Role.INVENTORY_MANAGER,
  Role.FULFILMENT_STAFF,
  Role.SUPPORT_STAFF,
  Role.ANALYST,
] as const;

export class CreateStaffDto {
  @ApiProperty({ example: 'staff@ateevibes.com' })
  @IsEmail({}, { message: 'A valid staff email address is required' })
  @IsNotEmpty()
  email!: string;

  @ApiProperty({ example: 'Priya Mehta' })
  @IsString()
  @IsNotEmpty()
  name!: string;

  @ApiProperty({ example: 'StrongP@ssw0rd' })
  @IsString()
  @IsNotEmpty()
  @MinLength(8, { message: 'Password must be at least 8 characters' })
  password!: string;

  @ApiProperty({ enum: ASSIGNABLE_STAFF_ROLES, example: Role.SUPPORT_STAFF })
  @IsIn(ASSIGNABLE_STAFF_ROLES, { message: 'Valid non-owner staff role is required' })
  @IsNotEmpty()
  role!: Role;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  phone?: string;
}

export class UpdateStaffStatusDto {
  @ApiProperty({ example: true })
  @IsBoolean()
  isActive!: boolean;
}
