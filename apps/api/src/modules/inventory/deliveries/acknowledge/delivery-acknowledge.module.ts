import { Module } from '@nestjs/common';

import { AuditModule } from '../../../../platform/audit/audit.module';
import { EventsModule } from '../../../../platform/events/events.module';
import { SalesOrdersModule } from '../../../sales-orders/sales-orders.module';
import { DeliveryOrdersCaller } from '../delivery-orders.caller';
import { DeliveryAcknowledgeController } from './delivery-acknowledge.controller';
import { DeliveryAcknowledgeService } from './delivery-acknowledge.service';

@Module({
  imports: [AuditModule, EventsModule, SalesOrdersModule],
  controllers: [DeliveryAcknowledgeController],
  providers: [DeliveryOrdersCaller, DeliveryAcknowledgeService],
})
export class DeliveryAcknowledgeModule {}
