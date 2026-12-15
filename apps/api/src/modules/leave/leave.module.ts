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
import { LeaveBalancesController } from './leave-balances.controller';
import { LeaveConfigController } from './leave-config.controller';
import { LeaveCoreModule } from './leave.core.module';
import {
  LeaveRequestsController,
  LeaveOverviewController,
} from './requests/leave-requests.controller';
import { LeaveRequestsService } from './requests/leave-requests.service';
import { LeaveRequestSubject } from './requests/leave-request.subject';
import { LeaveRequestOwnerPolicy } from './requests/leave-request-document.policy';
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
  ],
  exports: [LeaveCoreModule],
})
export class LeaveModule implements OnModuleInit {
  constructor(
    private readonly approvals: ApprovalsService,
    private readonly documents: DocumentsService,
    private readonly subject: LeaveRequestSubject,
    private readonly policy: LeaveRequestOwnerPolicy,
  ) {}

  /** Each registry throws on a duplicate, so this runs once per process, when the module starts. */
  onModuleInit(): void {
    this.approvals.registerSubject(this.subject);
    this.documents.registerOwner(this.policy);
  }
}
