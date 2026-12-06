import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';

import {
  MaintenanceProcessor,
  MaintenanceScheduler,
  MaintenanceSweeper,
} from './maintenance.sweeper';
import { MAINTENANCE_QUEUE } from './queue.constants';

/** The maintenance queue's processor and schedule. Imported only by WorkerModule: the API never consumes jobs. */
@Module({
  imports: [BullModule.registerQueue({ name: MAINTENANCE_QUEUE })],
  providers: [MaintenanceSweeper, MaintenanceProcessor, MaintenanceScheduler],
})
export class MaintenanceWorkerModule {}
