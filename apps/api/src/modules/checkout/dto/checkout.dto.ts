import {
  IsString,
  IsNotEmpty,
  IsArray,
  IsInt,
  IsEnum,
  IsEmail,
  Matches,
  IsOptional,
  IsBoolean,
  Min,
  Max,
  ValidateNested,
  ArrayMinSize,
} from "class-validator";
import { Type } from "class-transformer";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  PaymentMethod,
  MAX_QTY_PER_LINE,
  CreateOrderPayload,
  QuoteRequestPayload,
  CheckoutItemPayload,
  ShippingAddressPayload,
} from "@ateevibes/shared";

const PHONE_PATTERN = /^(?:\+?91[\s-]?)?[6-9]\d{9}$|^\+?\d{10,15}$/;

export class CheckoutItemDto implements CheckoutItemPayload {
  @ApiProperty({ example: "prod-uuid" })
  @IsString()
  @IsNotEmpty()
  productId!: string;

  @ApiProperty({ example: "variant-uuid" })
  @IsString()
  @IsNotEmpty()
  variantId!: string;

  @ApiProperty({ example: "M" })
  @IsString()
  @IsNotEmpty()
  size!: string;

  @ApiProperty({ example: 1 })
  @IsInt()
  @Min(1)
  @Max(MAX_QTY_PER_LINE)
  quantity!: number;
}

export class ShippingAddressDto implements ShippingAddressPayload {
  @ApiProperty({ example: "Naman Lunia" })
  @IsString()
  @IsNotEmpty()
  fullName!: string;

  @ApiProperty({ example: "9876543210" })
  @IsString()
  @IsNotEmpty()
  @Matches(PHONE_PATTERN, { message: "Valid phone number is required" })
  phone!: string;

  @ApiProperty({ example: "naman@ateevibes.com" })
  @IsEmail({}, { message: "Valid email address is required" })
  @IsNotEmpty()
  email!: string;

  @ApiProperty({ example: "Flat 402, Royal Palms" })
  @IsString()
  @IsNotEmpty()
  addressLine1!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  addressLine2?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  landmark?: string;

  @ApiProperty({ example: "Mumbai" })
  @IsString()
  @IsNotEmpty()
  city!: string;

  @ApiProperty({ example: "Maharashtra" })
  @IsString()
  @IsNotEmpty()
  state!: string;

  @ApiProperty({ example: "400001" })
  @IsString()
  @IsNotEmpty()
  pincode!: string;
}

export class QuoteCheckoutDto implements QuoteRequestPayload {
  @ApiProperty({ type: [CheckoutItemDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => CheckoutItemDto)
  items!: CheckoutItemDto[];

  @ApiPropertyOptional({ example: "ATEE10" })
  @IsOptional()
  @IsString()
  promoCode?: string;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  isCod?: boolean;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  isExpress?: boolean;

  @ApiPropertyOptional({ example: "naman@ateevibes.com" })
  @IsOptional()
  @IsEmail()
  email?: string;

  @ApiPropertyOptional({ example: "9876543210" })
  @IsOptional()
  @Matches(PHONE_PATTERN, { message: "Valid phone number is required" })
  phone?: string;
}

export class CreateOrderDto implements CreateOrderPayload {
  @ApiProperty({ type: [CheckoutItemDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => CheckoutItemDto)
  items!: CheckoutItemDto[];

  @ApiProperty({ type: ShippingAddressDto })
  @ValidateNested()
  @Type(() => ShippingAddressDto)
  shippingAddress!: ShippingAddressDto;

  @ApiProperty({ enum: PaymentMethod, example: PaymentMethod.UPI })
  @IsEnum(PaymentMethod)
  @IsNotEmpty()
  paymentMethod!: PaymentMethod;

  @ApiPropertyOptional({ example: "ATEE10" })
  @IsOptional()
  @IsString()
  promoCode?: string;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  isCod?: boolean;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  isExpress?: boolean;
}
