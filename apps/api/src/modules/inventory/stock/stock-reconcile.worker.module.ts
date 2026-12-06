// Stock reconcile worker (P7 unit S22): the daily check of stored stock totals against their movements. Imported
// only by WorkerModule. TenantRunner comes from the global DbModule; NotifyService reads UserDirectory from the
// worker's global UsersModule.
import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';

import { AuditModule } from '../../../platform/audit/audit.module';
import { NotifyModule } from '../../../platform/notify/notify.module';
import {
  STOCK_RECONCILE_QUEUE,
  StockReconcileProcessor,
  StockReconcileScheduler,
  StockReconcileSweeper,
} from './stock-reconcile.sweeper';

@Module({
  imports: [AuditModule, NotifyModule, BullModule.registerQueue({ name: STOCK_RECONCILE_QUEUE })],
  providers: [StockReconcileSweeper, StockReconcileProcessor, StockReconcileScheduler],
})
export class StockReconcileWorkerModule {}
