// Reorder rules and alerts (P7 unit S36): routes, immediate rule evaluation and purchase requests.
import { Module } from '@nestjs/common';

import { AuditModule } from '../../../platform/audit/audit.module';
import { NotifyModule } from '../../../platform/notify/notify.module';
import { PurchaseRequestsModule } from '../../procurement/requests/purchase-requests.module';
import { ReorderAlertWriter } from './reorder-alerts';
import { ReorderCaller } from './reorder.caller';
import { ReorderController } from './reorder.controller';
import { ReorderService } from './reorder.service';

@Module({
  imports: [AuditModule, NotifyModule, PurchaseRequestsModule],
  controllers: [ReorderController],
  providers: [ReorderService, ReorderCaller, ReorderAlertWriter],
})
export class ReorderModule {}
