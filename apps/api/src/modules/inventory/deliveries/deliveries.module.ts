// Delivery orders (P7 unit S28): documents, reservation and serial allocation. S29 adds dispatch in its own modules.
import { Module } from '@nestjs/common';

import { AuditModule } from '../../../platform/audit/audit.module';
import { SettingsModule } from '../../../platform/settings/settings.module';
import { StockModule } from '../stock/stock.module';
import { DeliveryOrdersController } from './delivery-orders.controller';
import { DeliveryOrdersCaller } from './delivery-orders.caller';
import { DeliveryOrdersService } from './delivery-orders.service';

@Module({
  imports: [AuditModule, StockModule, SettingsModule],
  controllers: [DeliveryOrdersController],
  providers: [DeliveryOrdersService, DeliveryOrdersCaller],
  exports: [DeliveryOrdersService],
})
export class DeliveriesModule {}
