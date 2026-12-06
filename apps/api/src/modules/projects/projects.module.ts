// Projects module (P5-U3): the REST routes of handovers, projects and project budgets, and the registration of the
// project_budget and project_cancellation approval subjects. Imports AuditModule, SettingsModule (NumberingService
// for project codes), NotifyModule (bell notices of handovers and cancellations) and ApprovalsModule (budget and
// cancellation requests); the database is global. Exports ProjectsLifecycleService (the only writer of a project's
// status: U6 calls its in-tx UAT, plan-version and CR methods), HandoversService and BudgetsService (U4, U6 and U7
// read and revise through them).
// onDecided runs only from ApprovalsService.act (an API route), so the worker never needs the subjects.
import { Module, type OnModuleInit } from '@nestjs/common';

import { AuditModule } from '../../platform/audit/audit.module';
import { AuditService } from '../../platform/audit/audit.service';
import { NotifyModule } from '../../platform/notify/notify.module';
import { SettingsModule } from '../../platform/settings/settings.module';
import { CommentsModule } from '../comments/comments.module';
import { CommentsService } from '../comments/comments.service';
import { SearchModule } from '../search/search.module';
import { SearchService } from '../search/search.service';
import { ApprovalsModule } from '../approvals/approvals.module';
import { ApprovalsService } from '../approvals/requests.service';
import { ProjectCommentSubject } from './project.comment-subject';
import { PROJECT_SEARCH } from './project.search-provider';
import { BudgetsController } from './budgets.controller';
import { BudgetsService } from './budgets.service';
import { HandoversController } from './handovers.controller';
import { HandoversService } from './handovers.service';
import { ProjectBudgetSubject } from './project-budget.subject';
import { ProjectCancellationSubject } from './project-cancellation.subject';
import { ProjectsCaller } from './projects.caller';
import { ProjectsController } from './projects.controller';
import { ProjectsLifecycleService } from './projects-lifecycle.service';

@Module({
  imports: [
    SearchModule,
    AuditModule,
    SettingsModule,
    NotifyModule,
    ApprovalsModule,
    CommentsModule,
  ],
  controllers: [HandoversController, ProjectsController, BudgetsController],
  providers: [ProjectsCaller, ProjectsLifecycleService, HandoversService, BudgetsService],
  exports: [ProjectsLifecycleService, HandoversService, BudgetsService],
})
export class ProjectsModule implements OnModuleInit {
  constructor(
    private readonly approvals: ApprovalsService,
    private readonly audit: AuditService,
    private readonly lifecycle: ProjectsLifecycleService,
    private readonly comments: CommentsService,
    private readonly search: SearchService,
  ) {}

  /** The registry throws on a duplicate, so this runs once, when the module starts. */
  onModuleInit(): void {
    this.approvals.registerSubject(new ProjectBudgetSubject(this.lifecycle, this.audit));
    this.approvals.registerSubject(new ProjectCancellationSubject(this.lifecycle, this.audit));
    this.comments.registerSubject(new ProjectCommentSubject());
    this.search.registerProvider(PROJECT_SEARCH);
  }
}
