// People lane (P7): the attendance services and handlers that need no route, no documents kernel and no sign-in, so the
// worker (AttendanceWorkerModule) can load them. H18 adds check-ins; H20 adds the day calculation.
import { Module, type OnModuleInit } from '@nestjs/common';

import { AuditModule } from '../../platform/audit/audit.module';
import { EmployeesCoreModule } from '../employees/employees.core.module';
import { PeopleRetentionCoreModule } from '../people-retention/people-retention.core.module';
import { RetentionService } from '../people-retention/retention.service';
import { AttendanceCaller } from './attendance.caller';
import { RawPunchesRetentionHandler } from './raw-logs.retention';
import { ShiftAssignmentsService } from './shifts/shift-assignments.service';
import { ShiftsService } from './shifts/shifts.service';

@Module({
  imports: [EmployeesCoreModule, PeopleRetentionCoreModule, AuditModule],
  providers: [AttendanceCaller, ShiftsService, ShiftAssignmentsService, RawPunchesRetentionHandler],
  exports: [AttendanceCaller, ShiftsService, ShiftAssignmentsService],
})
export class AttendanceCoreModule implements OnModuleInit {
  constructor(
    private readonly retention: RetentionService,
    private readonly rawPunches: RawPunchesRetentionHandler,
  ) {}

  /** The registry throws on a duplicate, so this runs once, when the module starts. */
  onModuleInit(): void {
    this.retention.registerHandler(this.rawPunches);
  }
}
