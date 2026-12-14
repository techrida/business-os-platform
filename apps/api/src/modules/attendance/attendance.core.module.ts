// People lane (P7): the attendance services and handlers that need no route, no documents kernel and no sign-in, so the
// worker (AttendanceWorkerModule) can load them. H18 adds check-ins; H20 adds the day calculation.
import { Module, type OnModuleInit } from '@nestjs/common';

import { AuditModule } from '../../platform/audit/audit.module';
import { DocumentsCoreModule } from '../../platform/documents/documents.core.module';
import { NotifyModule } from '../../platform/notify/notify.module';
import { NotifyService } from '../../platform/notify/notify.service';
import { EmployeesCoreModule } from '../employees/employees.core.module';
import { PeopleDailyService } from '../employees/people-daily.service';
import { PeopleRetentionCoreModule } from '../people-retention/people-retention.core.module';
import { RetentionService } from '../people-retention/retention.service';
import { AttendanceCaller } from './attendance.caller';
import { checkinPhotosStep } from './checkins/checkin-photos.step';
import {
  CheckinLocationRetentionHandler,
  CheckinPhotoRetentionHandler,
} from './checkins/checkins.retention';
import { RawPunchesRetentionHandler } from './raw-logs.retention';
import { ShiftAssignmentsService } from './shifts/shift-assignments.service';
import { ShiftsService } from './shifts/shifts.service';

@Module({
  imports: [
    EmployeesCoreModule,
    PeopleRetentionCoreModule,
    AuditModule,
    NotifyModule,
    DocumentsCoreModule,
  ],
  providers: [
    AttendanceCaller,
    ShiftsService,
    ShiftAssignmentsService,
    RawPunchesRetentionHandler,
    CheckinPhotoRetentionHandler,
    CheckinLocationRetentionHandler,
  ],
  exports: [AttendanceCaller, ShiftsService, ShiftAssignmentsService],
})
export class AttendanceCoreModule implements OnModuleInit {
  constructor(
    private readonly retention: RetentionService,
    private readonly daily: PeopleDailyService,
    private readonly notify: NotifyService,
    private readonly rawPunches: RawPunchesRetentionHandler,
    private readonly checkinPhotos: CheckinPhotoRetentionHandler,
    private readonly checkinLocations: CheckinLocationRetentionHandler,
  ) {}

  /** The registry throws on a duplicate, so this runs once, when the module starts. */
  onModuleInit(): void {
    this.retention.registerHandler(this.rawPunches);
    this.retention.registerHandler(this.checkinPhotos);
    this.retention.registerHandler(this.checkinLocations);
    this.daily.registerStep(checkinPhotosStep(this.notify));
  }
}
