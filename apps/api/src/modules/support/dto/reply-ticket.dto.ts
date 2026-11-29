import { IsBoolean, IsNotEmpty, IsOptional, IsString } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class AdminReplyTicketDto {
  @ApiProperty({ example: 'Your replacement order has shipped.' })
  @IsString()
  @IsNotEmpty()
  message!: string;

  @ApiProperty({ default: false })
  @IsBoolean()
  isInternalNote!: boolean;

  @ApiPropertyOptional({ example: 'IN_PROGRESS' })
  @IsOptional()
  @IsString()
  statusUpdate?: string;
}
