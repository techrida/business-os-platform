// People lane (P7): expenses. API only: it imports DocumentsModule, which needs AppConfig (API config). The worker
// imports ExpensesCoreModule instead. H15 adds the approval route and the payment handoff; H16 adds advances.
import './expenses.reach';

import { Module, type OnModuleInit } from '@nestjs/common';

import { DocumentsModule } from '../../platform/documents/documents.module';
import { DocumentsService } from '../../platform/documents/documents.service';
import { AuditModule } from '../../platform/audit/audit.module';
import { NotifyModule } from '../../platform/notify/notify.module';
import { SettingsModule } from '../../platform/settings/settings.module';
import { ApprovalsModule } from '../approvals/approvals.module';
import { ApprovalsService } from '../approvals/requests.service';
import { EmployeesCoreModule } from '../employees/employees.core.module';
import { WorkSummaryModule } from '../me/work-summary.module';
import { WorkSummaryService } from '../me/work-summary.service';
import { LedgerModule } from '../ledger/ledger.module';
import { ExpenseApprovalService } from './approval/expense-approval.service';
import { ExpenseClaimDocumentPolicy } from './expense-claim-document.policy';
import { ExpenseClaimSubject } from './expense-claim.subject';
import { ExpenseClaimsController } from './expense-claims.controller';
import { ExpenseClaimsService } from './expense-claims.service';
import { ExpenseConfigController } from './expense-config.controller';
import { ExpensesCaller } from './expenses.caller';
import { ExpensesCoreModule } from './expenses.core.module';
import { ExpenseHandoffsController } from './handoffs/expense-handoffs.controller';
import { ExpenseHandoffsService } from './handoffs/expense-handoffs.service';
import { ExpensesTileProvider } from './expenses.my-work';
import { TravelAdvancesController } from './advances/travel-advances.controller';
import { AdvancesService } from './advances/travel-advances.service';
import { TravelAdvanceSubject } from './advances/travel-advance.subject';
import { TravelAdvanceOwnerPolicy } from './advances/travel-advance-document.policy';
import { ExpensePayoutPort } from './handoffs/expense-payout.port';

@Module({
  imports: [
    ExpensesCoreModule,
    EmployeesCoreModule,
    SettingsModule,
    DocumentsModule,
    AuditModule,
    NotifyModule,
    ApprovalsModule,
    WorkSummaryModule,
    LedgerModule,
  ],
  controllers: [
    ExpenseConfigController,
    ExpenseClaimsController,
    ExpenseHandoffsController,
    TravelAdvancesController,
  ],
  providers: [
    ExpensesCaller,
    ExpenseClaimsService,
    ExpenseClaimDocumentPolicy,
    ExpensesTileProvider,
    ExpenseApprovalService,
    ExpenseHandoffsService,
    ExpenseClaimSubject,
    AdvancesService,
    TravelAdvanceSubject,
    TravelAdvanceOwnerPolicy,
  ],
  exports: [ExpensesCoreModule, ExpenseClaimsService, AdvancesService],
})
export class ExpensesModule implements OnModuleInit {
  constructor(
    private readonly approvals: ApprovalsService,
    private readonly documents: DocumentsService,
    private readonly workSummary: WorkSummaryService,
    private readonly policy: ExpenseClaimDocumentPolicy,
    private readonly tile: ExpensesTileProvider,
    private readonly subject: ExpenseClaimSubject,
    private readonly advanceSubject: TravelAdvanceSubject,
    private readonly advancePolicy: TravelAdvanceOwnerPolicy,
    private readonly payout: ExpensePayoutPort,
    private readonly advancesService: AdvancesService,
  ) {}

  /** Each registry throws on a duplicate, so this runs once, when the module starts. */
  onModuleInit(): void {
    this.approvals.registerSubject(this.subject);
    this.documents.registerOwner(this.policy);
    this.workSummary.registerProvider(this.tile);
    this.approvals.registerSubject(this.advanceSubject);
    this.documents.registerOwner(this.advancePolicy);
    this.payout.registerAdvanceApplier(this.advancesService);
  }
}
