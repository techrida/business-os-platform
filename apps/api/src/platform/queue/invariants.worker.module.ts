import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';

import { AlertsModule } from '../alerts/alerts.module';
import { AuditModule } from '../audit/audit.module';
import { CoreConfig } from '../config/config';
import { DiskStorageAdapter, STORAGE_ADAPTER } from '../documents/storage.adapter';
import { SYSTEM_QUEUE } from './queue.constants';
import { InvariantsRunner, InvariantsScheduler } from './invariants.runner';

@Module({
  imports: [AuditModule, AlertsModule, BullModule.registerQueue({ name: SYSTEM_QUEUE })],
  providers: [
    {
      provide: STORAGE_ADAPTER,
      inject: [CoreConfig],
      useFactory: (config: CoreConfig) => new DiskStorageAdapter(config.FILES_ROOT),
    },
    InvariantsRunner,
    InvariantsScheduler,
  ],
  exports: [InvariantsRunner],
})
export class InvariantsWorkerModule {}
