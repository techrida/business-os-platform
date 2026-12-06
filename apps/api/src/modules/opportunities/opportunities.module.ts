// Opportunities module (P2 C2b): the pipeline's deals and their stage machine. Imports AuditModule for the
// domain event of a stage change; AuthzModule and the database are global. It exports OpportunitiesService
// so the quotations module can call markQuotationSent and markWon, and register its onLost handler (QuotationsModule.onModuleInit). The owner filter
// has a provider of its own (it reads the global RoleCache). Only AppModule imports it: the worker has no
// opportunity routes. NotifyModule (not global) carries the owner change's `crm.assigned` notice (F1-Q51).
import { Module, type OnModuleInit } from '@nestjs/common';

import { AuditModule } from '../../platform/audit/audit.module';
import { NotifyModule } from '../../platform/notify/notify.module';
import { CommentsModule } from '../comments/comments.module';
import { CommentsService } from '../comments/comments.service';
import { SearchModule } from '../search/search.module';
import { SearchService } from '../search/search.service';
import { LeadsModule } from '../leads/leads.module';
import { CreditHoldController } from './credit-hold.controller';
import { CreditHoldService } from './credit-hold.service';
import { LostReasonReportController } from './lost-reason-report.controller';
import { LostReasonReportService } from './lost-reason-report.service';
import { OpportunitiesCaller } from './opportunities.caller';
import { OpportunitiesController } from './opportunities.controller';
import { OpportunitiesService } from './opportunities.service';
import { OpportunityOwnerChangeController } from './opportunity-owner-change.controller';
import { OpportunityOwnerChangeService } from './opportunity-owner-change.service';
import { OpportunityOwnersService } from './opportunity-owners.service';
import { OpportunityCommentSubject } from './opportunity.comment-subject';
import { OPPORTUNITY_SEARCH } from './opportunity.search-provider';

@Module({
  imports: [SearchModule, AuditModule, LeadsModule, NotifyModule, CommentsModule],
  // The report controller goes first so `reports/...` is never read as an opportunity id.
  controllers: [
    LostReasonReportController,
    OpportunitiesController,
    OpportunityOwnerChangeController,
    CreditHoldController,
  ],
  providers: [
    OpportunitiesService,
    OpportunitiesCaller,
    OpportunityOwnersService,
    OpportunityOwnerChangeService,
    CreditHoldService,
    LostReasonReportService,
  ],
  exports: [OpportunitiesService],
})
export class OpportunitiesModule implements OnModuleInit {
  constructor(
    private readonly comments: CommentsService,
    private readonly search: SearchService,
  ) {}

  onModuleInit(): void {
    this.comments.registerSubject(new OpportunityCommentSubject());
    this.search.registerProvider(OPPORTUNITY_SEARCH);
  }
}
