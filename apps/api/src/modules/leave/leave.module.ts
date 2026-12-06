// People lane (P7): leave. H11 adds types, rules, leave years, balances and accrual; H12 adds requests; H13 the team
// calendar. API only (no module with controllers in the worker, R-10); H12 moves the daily-step parts to
// LeaveCoreModule, so: no DocumentsModule, AuthModule or CryptoModule, and the services the daily steps call never
// read the request store.
import './leave.reach';

import { Module, type OnModuleInit } from '@nestjs/common';

import { SettingsModule } from '../../platform/settings/settings.module';
import { EmployeesCoreModule } from '../employees/employees.core.module';
import { EmployeesService } from '../employees/employees.service';
import { PeopleDailyService } from '../employees/people-daily.service';
import { WorkSummaryModule } from '../me/work-summary.module';
import { WorkSummaryService } from '../me/work-summary.service';
import { WorkCalendarModule } from '../work-calendar/work-calendar.module';
import { WorkCalendarService } from '../work-calendar/work-calendar.service';
import { LeaveAccrualService } from './leave-accrual.service';
import { LeaveBalancesController } from './leave-balances.controller';
import { LeaveBalancesService } from './leave-balances.service';
import { LeaveConfigController } from './leave-config.controller';
import { LeaveConfigService } from './leave-config.service';
import { LeaveYearsService } from './leave-years.service';
import { LeaveCaller } from './leave.caller';
import { leaveAccrualStep, leaveYearCloseStep } from './leave.daily';
import { LeaveTileProvider } from './leave.my-work';

@Module({
  imports: [EmployeesCoreModule, WorkCalendarModule, SettingsModule, WorkSummaryModule],
  controllers: [LeaveConfigController, LeaveBalancesController],
  providers: [
    LeaveCaller,
    LeaveConfigService,
    LeaveYearsService,
    LeaveBalancesService,
    LeaveAccrualService,
    LeaveTileProvider,
  ],
  exports: [LeaveBalancesService, LeaveYearsService, LeaveConfigService],
})
export class LeaveModule implements OnModuleInit {
  constructor(
    private readonly daily: PeopleDailyService,
    private readonly calendar: WorkCalendarService,
    private readonly employees: EmployeesService,
    private readonly workSummary: WorkSummaryService,
    private readonly tile: LeaveTileProvider,
    private readonly accrual: LeaveAccrualService,
    private readonly years: LeaveYearsService,
    private readonly config: LeaveConfigService,
  ) {}

  /** Each registry throws on a duplicate, so this runs once per process, when the module starts. */
  onModuleInit(): void {
    this.calendar.registerGenderLookup({
      genderOf: (tx, scope, id) =>
        this.employees.getEmployeeRef(tx, scope, id).then((e) => e.gender),
    });
    this.daily.registerStep(leaveAccrualStep(this.config, this.accrual, this.years));
    this.daily.registerStep(leaveYearCloseStep(this.years));
    this.workSummary.registerProvider(this.tile);
  }
}
