// Timesheets module (P5 unit U5): the timesheet and cost rate routes, their services, and the registration of the
// timesheet_entry approval subject. Imports ApprovalsModule (the engine) and AuditModule; the database and authz are
// global. The subject's hooks are only called from ApprovalsService.act, an API route, so the worker needs none.
import { Module, type OnModuleInit } from '@nestjs/common';

import { AuditModule } from '../../platform/audit/audit.module';
import { ApprovalsModule } from '../approvals/approvals.module';
import { ApprovalsService } from '../approvals/requests.service';
import { CostRatesService } from './cost-rates.service';
import { TimesheetEntriesService } from './timesheet-entries.service';
import { TimesheetEntrySubject } from './timesheet-entry.subject';
import { TimesheetsCaller } from './timesheets.caller';
import { TimesheetsController } from './timesheets.controller';

@Module({
  imports: [ApprovalsModule, AuditModule],
  controllers: [TimesheetsController],
  providers: [CostRatesService, TimesheetEntriesService, TimesheetsCaller],
  exports: [CostRatesService, TimesheetEntriesService],
})
export class TimesheetsModule implements OnModuleInit {
  constructor(private readonly approvals: ApprovalsService) {}

  /** The registry throws on a duplicate, so this runs once, when the module starts. */
  onModuleInit(): void {
    this.approvals.registerSubject(new TimesheetEntrySubject());
  }
}
