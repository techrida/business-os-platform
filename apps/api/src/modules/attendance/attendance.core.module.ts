// People lane (P7): the attendance services and handlers that need no route, no documents kernel and no sign-in, so the
// worker (AttendanceWorkerModule) can load them. H18 adds check-ins; H20 adds the day calculation.
// H22: AttendancePeriodsService (worker-safe period reads and the reopen listener registry), the correction punch source and the lock check.
import { Module, type OnModuleInit } from '@nestjs/common';

import { AuditModule } from '../../platform/audit/audit.module';
import { DocumentsCoreModule } from '../../platform/documents/documents.core.module';
import { NotifyModule } from '../../platform/notify/notify.module';
import { NotifyService } from '../../platform/notify/notify.service';
import { EmployeesCoreModule } from '../employees/employees.core.module';
import { LeaveCoreModule } from '../leave/leave.core.module';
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
import { WorkCalendarCoreModule } from '../work-calendar/work-calendar.core.module';
import { WorkCalendarService } from '../work-calendar/work-calendar.service';
import {
  AttendanceDayInputsService,
  devicePunchSource,
  webCheckinSource,
} from './days/attendance-day-inputs';
import { AttendanceDaysReadService } from './days/attendance-days-read.service';
import { AttendanceDaysService } from './days/attendance-days.service';
import { attendanceCalendarListener } from './days/attendance-calendar.listener';
import './days/attendance-days.reach';
import './corrections/corrections.reach';
import { correctionPunchSource } from './corrections/correction-punch.source';
import { AttendancePeriodsService } from './periods/periods.service';

@Module({
  imports: [
    EmployeesCoreModule,
    PeopleRetentionCoreModule,
    AuditModule,
    NotifyModule,
    DocumentsCoreModule,
    WorkCalendarCoreModule,
    LeaveCoreModule,
  ],
  providers: [
    AttendanceCaller,
    ShiftsService,
    ShiftAssignmentsService,
    RawPunchesRetentionHandler,
    CheckinPhotoRetentionHandler,
    CheckinLocationRetentionHandler,
    AttendanceDayInputsService,
    AttendanceDaysService,
    AttendanceDaysReadService,
    AttendancePeriodsService,
  ],
  exports: [
    AttendanceCaller,
    ShiftsService,
    ShiftAssignmentsService,
    AttendanceDayInputsService,
    AttendanceDaysService,
    AttendanceDaysReadService,
    AttendancePeriodsService,
  ],
})
export class AttendanceCoreModule implements OnModuleInit {
  constructor(
    private readonly retention: RetentionService,
    private readonly daily: PeopleDailyService,
    private readonly notify: NotifyService,
    private readonly rawPunches: RawPunchesRetentionHandler,
    private readonly checkinPhotos: CheckinPhotoRetentionHandler,
    private readonly checkinLocations: CheckinLocationRetentionHandler,
    private readonly inputs: AttendanceDayInputsService,
    private readonly calendar: WorkCalendarService,
    private readonly days: AttendanceDaysService,
    private readonly periods: AttendancePeriodsService,
  ) {}

  /** The registry throws on a duplicate, so this runs once, when the module starts. */
  onModuleInit(): void {
    this.retention.registerHandler(this.rawPunches);
    this.retention.registerHandler(this.checkinPhotos);
    this.retention.registerHandler(this.checkinLocations);
    this.daily.registerStep(checkinPhotosStep(this.notify));
    this.inputs.registerPunchSource(devicePunchSource());
    this.inputs.registerPunchSource(webCheckinSource());
    this.calendar.registerChangeListener(attendanceCalendarListener());
    this.inputs.registerPunchSource(correctionPunchSource());
    this.days.registerLockCheck({
      lockedDays: (tx, scope, from, to) => this.periods.lockedDays(tx, scope, from, to),
    });
  }
}
