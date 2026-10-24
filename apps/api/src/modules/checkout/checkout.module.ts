import { Module } from '@nestjs/common';
import { CheckoutService } from './checkout.service';
import { CheckoutController } from './checkout.controller';
import { InventoryModule } from '../inventory/inventory.module';
import { JwtModule } from '@nestjs/jwt';

@Module({
  imports: [InventoryModule, JwtModule.register({})],
  controllers: [CheckoutController],
  providers: [CheckoutService],
  exports: [CheckoutService],
})
export class CheckoutModule {}
