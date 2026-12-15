// People lane (P7): the attendance import-expiry (H17) and calculation (H20) processors and schedulers. Imported only by WorkerModule.
// Never import a module with controllers here; import a controller-free <Name>CoreModule (RESOLUTIONS-R3 R-10).
import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';

import { AuditModule } from '../../platform/audit/audit.module';
import { AttendanceCoreModule } from './attendance.core.module';
import {
  ATTENDANCE_CALC_QUEUE,
  AttendanceCalcProcessor,
  AttendanceCalcScheduler,
} from './days/attendance-calc.processor';
import {
  ATTENDANCE_IMPORT_EXPIRY_QUEUE,
  AttendanceImportExpiryProcessor,
  AttendanceImportExpiryScheduler,
} from './import-expiry.sweeper';

@Module({
  imports: [
    AttendanceCoreModule,
    AuditModule,
    BullModule.registerQueue({ name: ATTENDANCE_IMPORT_EXPIRY_QUEUE }),
    BullModule.registerQueue({ name: ATTENDANCE_CALC_QUEUE }),
  ],
  providers: [
    AttendanceImportExpiryProcessor,
    AttendanceImportExpiryScheduler,
    AttendanceCalcProcessor,
    AttendanceCalcScheduler,
  ],
})
export class AttendanceWorkerModule {}
