// Timesheets module (P5 unit U5): the timesheet and cost rate routes, their services, and the registration of the
// timesheet_entry approval subject. Imports ApprovalsModule (the engine), AuditModule, and AuthModule (the ID-token
// verifier for the step-up check of a bulk decision, K7, as ApprovalsHttpModule does), and EmployeesCoreModule
// (ReportingLineService: the line manager the timesheet route's stage 1 is sent to, P7 H08); the database and authz are
// global. The subject's hooks are only called from ApprovalsService.act, an API route, so the worker needs none, and
// this module (with its API-only AuthModule) is for the API only.
import { Module, type OnModuleInit } from '@nestjs/common';

import { AuditModule } from '../../platform/audit/audit.module';
import { AuthModule } from '../../platform/auth/auth.module';
import { STEP_UP_MAX_AGE_SECONDS, stepUpMaxAgeFromEnv } from '../../platform/auth/step-up';
import { ApprovalsModule } from '../approvals/approvals.module';
import { ApprovalsService } from '../approvals/requests.service';
import { EmployeesCoreModule } from '../employees/employees.core.module';
import { CostRatesService } from './cost-rates.service';
import { TimesheetEntriesService } from './timesheet-entries.service';
import { TimesheetEntrySubject } from './timesheet-entry.subject';
import { TimesheetsCaller } from './timesheets.caller';
import { TimesheetsController } from './timesheets.controller';

@Module({
  imports: [ApprovalsModule, AuditModule, AuthModule, EmployeesCoreModule],
  controllers: [TimesheetsController],
  providers: [
    CostRatesService,
    TimesheetEntriesService,
    TimesheetsCaller,
    // K7: how recent a sign-in a Founder decision needs, read as ApprovalsHttpModule reads it.
    {
      provide: STEP_UP_MAX_AGE_SECONDS,
      useFactory: () => stepUpMaxAgeFromEnv(process.env.STEP_UP_MAX_AGE_SECONDS),
    },
  ],
  exports: [CostRatesService, TimesheetEntriesService],
})
export class TimesheetsModule implements OnModuleInit {
  constructor(private readonly approvals: ApprovalsService) {}

  /** The registry throws on a duplicate, so this runs once, when the module starts. */
  onModuleInit(): void {
    this.approvals.registerSubject(new TimesheetEntrySubject());
  }
}
