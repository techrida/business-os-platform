// People lane (P7): leave. H11 adds types, rules, leave years, balances and accrual; H12 adds requests; H13 the team
// calendar. API only (no module with controllers in the worker, R-10); H12 moves the daily-step parts to
// LeaveCoreModule, so keep its imports worker-safe and never read the request store from a daily step.
import './leave.reach';
import './requests/leave-requests.reach';

import { Module, type OnModuleInit } from '@nestjs/common';

import { SettingsModule } from '../../platform/settings/settings.module';
import { EmployeesCoreModule } from '../employees/employees.core.module';
import { WorkCalendarModule } from '../work-calendar/work-calendar.module';
import { PeopleRetentionModule } from '../people-retention/people-retention.module';
import { DocumentsModule } from '../../platform/documents/documents.module';
import { DocumentsService } from '../../platform/documents/documents.service';
import { ApprovalsModule } from '../approvals/approvals.module';
import { ApprovalsService } from '../approvals/requests.service';
import { NotifyModule } from '../../platform/notify/notify.module';
import { AuditModule } from '../../platform/audit/audit.module';
import { WorkSummaryModule } from '../me/work-summary.module';
import { WorkSummaryService } from '../me/work-summary.service';
import { LeaveBalancesController } from './leave-balances.controller';
import { LeaveConfigController } from './leave-config.controller';
import { LeaveCoreModule } from './leave.core.module';
import { LeaveTileProvider } from './leave.my-work';
import {
  LeaveRequestsController,
  LeaveOverviewController,
} from './requests/leave-requests.controller';
import { LeaveRequestsService } from './requests/leave-requests.service';
import { LeaveRequestSubject } from './requests/leave-request.subject';
import { LeaveRequestOwnerPolicy } from './requests/leave-request-document.policy';
import { LeaveAwaySource } from './requests/leave-away.source';
import { LeaveTeamCalendarController } from './team-calendar/team-calendar.controller';
import { LeaveConflictsService } from './team-calendar/leave-conflicts';
import { LeaveTeamCalendarService } from './team-calendar/team-calendar.service';

@Module({
  imports: [
    LeaveCoreModule,
    EmployeesCoreModule,
    SettingsModule,
    DocumentsModule,
    ApprovalsModule,
    NotifyModule,
    AuditModule,
    PeopleRetentionModule,
    WorkCalendarModule,
    WorkSummaryModule,
  ],
  controllers: [
    LeaveConfigController,
    LeaveBalancesController,
    LeaveRequestsController,
    LeaveOverviewController,
    LeaveTeamCalendarController,
  ],
  providers: [
    LeaveRequestsService,
    LeaveRequestSubject,
    LeaveRequestOwnerPolicy,
    LeaveConflictsService,
    LeaveTeamCalendarService,
    LeaveTileProvider,
    LeaveAwaySource,
  ],
  exports: [LeaveCoreModule],
})
export class LeaveModule implements OnModuleInit {
  constructor(
    private readonly approvals: ApprovalsService,
    private readonly documents: DocumentsService,
    private readonly subject: LeaveRequestSubject,
    private readonly policy: LeaveRequestOwnerPolicy,
    private readonly workSummary: WorkSummaryService,
    private readonly tile: LeaveTileProvider,
    private readonly away: LeaveAwaySource,
  ) {}

  /** Each registry throws on a duplicate, so this runs once per process, when the module starts. */
  onModuleInit(): void {
    this.approvals.registerSubject(this.subject);
    this.documents.registerOwner(this.policy);
    this.workSummary.registerProvider(this.tile);
    this.workSummary.registerAwaySource(this.away);
  }
}
