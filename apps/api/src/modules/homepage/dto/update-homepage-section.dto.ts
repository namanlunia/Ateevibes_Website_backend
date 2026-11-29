import { IsBoolean, IsObject, IsOptional, IsString } from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';

export class UpdateHomepageSectionDto {
  @ApiPropertyOptional({ example: 'Hero Campaign' })
  @IsOptional()
  @IsString()
  title?: string;

  @ApiPropertyOptional({ example: 'Seasonal drop' })
  @IsOptional()
  @IsString()
  subtitle?: string;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  isVisible?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsObject()
  configJson?: Record<string, any>;
}
