// People lane (P7): the people.retention processor and scheduler, filled by H05. Imported only by WorkerModule.
// Never import a module with controllers here; import a controller-free <Name>CoreModule (RESOLUTIONS-R3 R-10).
import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';

import { PeopleRetentionCoreModule } from './people-retention.core.module';
import {
  PEOPLE_RETENTION_QUEUE,
  PeopleRetentionProcessor,
  PeopleRetentionScheduler,
} from './retention.processor';

@Module({
  imports: [PeopleRetentionCoreModule, BullModule.registerQueue({ name: PEOPLE_RETENTION_QUEUE })],
  providers: [PeopleRetentionProcessor, PeopleRetentionScheduler],
})
export class PeopleRetentionWorkerModule {}
