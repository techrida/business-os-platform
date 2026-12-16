// People lane (P7): worker-safe leave services. This module has no controllers.
import { Module, type OnModuleInit } from '@nestjs/common';

import { DocumentsCoreModule } from '../../platform/documents/documents.core.module';
import { NotifyModule } from '../../platform/notify/notify.module';
import { PeopleRetentionCoreModule } from '../people-retention/people-retention.core.module';
import { RetentionService } from '../people-retention/retention.service';
import { PeopleDailyService } from '../employees/people-daily.service';
import { EmployeesCoreModule } from '../employees/employees.core.module';
import { EmployeesService } from '../employees/employees.service';
import { SettingsModule } from '../../platform/settings/settings.module';
import { WorkCalendarCoreModule } from '../work-calendar/work-calendar.core.module';
import { WorkCalendarService } from '../work-calendar/work-calendar.service';
import { LeaveAccrualService } from './leave-accrual.service';
import { LeaveBalancesService } from './leave-balances.service';
import { LeaveConfigService } from './leave-config.service';
import { LeaveYearsService } from './leave-years.service';
import { LeaveCaller } from './leave.caller';
import { leaveAccrualStep, leaveYearCloseStep } from './leave.daily';
import { LeaveRequestsReadService } from './requests/leave-requests-read.service';
import { LeaveEvidenceRetentionHandler } from './requests/leave-requests.retention';
import { LeaveCalendarListener } from './requests/leave-calendar.listener';

@Module({
  imports: [
    EmployeesCoreModule,
    WorkCalendarCoreModule,
    SettingsModule,
    PeopleRetentionCoreModule,
    DocumentsCoreModule,
    NotifyModule,
  ],
  providers: [
    LeaveCaller,
    LeaveConfigService,
    LeaveYearsService,
    LeaveBalancesService,
    LeaveAccrualService,
    LeaveRequestsReadService,
    LeaveEvidenceRetentionHandler,
    LeaveCalendarListener,
  ],
  exports: [
    LeaveCaller,
    LeaveConfigService,
    LeaveYearsService,
    LeaveBalancesService,
    LeaveAccrualService,
    LeaveRequestsReadService,
  ],
})
export class LeaveCoreModule implements OnModuleInit {
  constructor(
    private readonly daily: PeopleDailyService,
    private readonly calendar: WorkCalendarService,
    private readonly employees: EmployeesService,
    private readonly retention: RetentionService,
    private readonly accrual: LeaveAccrualService,
    private readonly years: LeaveYearsService,
    private readonly config: LeaveConfigService,
    private readonly evidence: LeaveEvidenceRetentionHandler,
    private readonly listener: LeaveCalendarListener,
  ) {}

  onModuleInit(): void {
    this.calendar.registerGenderLookup({
      genderOf: (tx, scope, id) =>
        this.employees.getEmployeeRef(tx, scope, id).then((e) => e.gender),
    });
    this.daily.registerStep(leaveAccrualStep(this.config, this.accrual, this.years));
    this.daily.registerStep(leaveYearCloseStep(this.years));
    this.retention.registerHandler(this.evidence);
    this.calendar.registerChangeListener(this.listener);
  }
}
