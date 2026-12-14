// People lane (P7): worker-safe leave services. This module has no controllers.
import { Module, type OnModuleInit } from '@nestjs/common';

import { DocumentsCoreModule } from '../../platform/documents/documents.core.module';
import { NotifyModule } from '../../platform/notify/notify.module';
import { PeopleRetentionCoreModule } from '../people-retention/people-retention.core.module';
import { RetentionService } from '../people-retention/retention.service';
import { PeopleDailyService } from '../employees/people-daily.service';
import { EmployeesCoreModule } from '../employees/employees.core.module';
import { EmployeesService } from '../employees/employees.service';
import { WorkSummaryModule } from '../me/work-summary.module';
import { WorkSummaryService } from '../me/work-summary.service';
import { SettingsModule } from '../../platform/settings/settings.module';
import { WorkCalendarCoreModule } from '../work-calendar/work-calendar.core.module';
import { WorkCalendarService } from '../work-calendar/work-calendar.service';
import { LeaveAccrualService } from './leave-accrual.service';
import { LeaveBalancesService } from './leave-balances.service';
import { LeaveConfigService } from './leave-config.service';
import { LeaveYearsService } from './leave-years.service';
import { LeaveCaller } from './leave.caller';
import { leaveAccrualStep, leaveYearCloseStep } from './leave.daily';
import { LeaveTileProvider } from './leave.my-work';
import { LeaveRequestsReadService } from './requests/leave-requests-read.service';
import { LeaveEvidenceRetentionHandler } from './requests/leave-requests.retention';
import { LeaveCalendarListener } from './requests/leave-calendar.listener';
import { LeaveAwaySource } from './requests/leave-away.source';

@Module({
  imports: [
    EmployeesCoreModule,
    WorkCalendarCoreModule,
    SettingsModule,
    WorkSummaryModule,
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
    LeaveTileProvider,
    LeaveRequestsReadService,
    LeaveEvidenceRetentionHandler,
    LeaveCalendarListener,
    LeaveAwaySource,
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
    private readonly workSummary: WorkSummaryService,
    private readonly retention: RetentionService,
    private readonly tile: LeaveTileProvider,
    private readonly accrual: LeaveAccrualService,
    private readonly years: LeaveYearsService,
    private readonly config: LeaveConfigService,
    private readonly evidence: LeaveEvidenceRetentionHandler,
    private readonly listener: LeaveCalendarListener,
    private readonly away: LeaveAwaySource,
  ) {}

  onModuleInit(): void {
    this.calendar.registerGenderLookup({
      genderOf: (tx, scope, id) =>
        this.employees.getEmployeeRef(tx, scope, id).then((e) => e.gender),
    });
    this.daily.registerStep(leaveAccrualStep(this.config, this.accrual, this.years));
    this.daily.registerStep(leaveYearCloseStep(this.years));
    this.workSummary.registerProvider(this.tile);
    this.retention.registerHandler(this.evidence);
    this.calendar.registerChangeListener(this.listener);
    this.workSummary.registerAwaySource(this.away);
  }
}
