// The reorder sweep worker (P7 unit S36), imported only by WorkerModule.
import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';

import { AuditModule } from '../../../platform/audit/audit.module';
import { NotifyModule } from '../../../platform/notify/notify.module';
import { ReorderAlertWriter } from './reorder-alerts';
import { REORDER_QUEUE } from './reorder.rules';
import { ReorderProcessor, ReorderScheduler, ReorderSweeper } from './reorder.sweeper';

@Module({
  imports: [AuditModule, NotifyModule, BullModule.registerQueue({ name: REORDER_QUEUE })],
  providers: [ReorderAlertWriter, ReorderSweeper, ReorderProcessor, ReorderScheduler],
})
export class ReorderWorkerModule {}
