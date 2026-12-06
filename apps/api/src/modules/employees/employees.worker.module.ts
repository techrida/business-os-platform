// People lane (P7): the people.daily processor and scheduler (P7 unit H02). Imported only by WorkerModule.
// Never import a module with controllers here; import a controller-free <Name>CoreModule (RESOLUTIONS-R3 R-10).
import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';

import { EmployeesCoreModule } from './employees.core.module';
import {
  PEOPLE_DAILY_QUEUE,
  PeopleDailyProcessor,
  PeopleDailyScheduler,
} from './people-daily.processor';

@Module({
  imports: [EmployeesCoreModule, BullModule.registerQueue({ name: PEOPLE_DAILY_QUEUE })],
  providers: [PeopleDailyProcessor, PeopleDailyScheduler],
})
export class EmployeesWorkerModule {}
