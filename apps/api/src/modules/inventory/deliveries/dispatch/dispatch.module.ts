import { Module } from '@nestjs/common';

import { AuditModule } from '../../../../platform/audit/audit.module';
import { EventsModule } from '../../../../platform/events/events.module';
import { SalesOrdersModule } from '../../../sales-orders/sales-orders.module';
import { StockModule } from '../../stock/stock.module';
import { DeliveryOrdersCaller } from '../delivery-orders.caller';
import { DeliveryNoteRenderNudgeModule } from '../render/delivery-note-render.nudge';
import { DeliveryDispatchController } from './delivery-dispatch.controller';
import { DeliveryDispatchService } from './delivery-dispatch.service';

@Module({
  imports: [
    AuditModule,
    EventsModule,
    SalesOrdersModule,
    StockModule,
    DeliveryNoteRenderNudgeModule,
  ],
  controllers: [DeliveryDispatchController],
  providers: [DeliveryOrdersCaller, DeliveryDispatchService],
})
export class DispatchModule {}
