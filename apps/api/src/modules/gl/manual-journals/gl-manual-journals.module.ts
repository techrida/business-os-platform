// Finance module of modules/gl/manual-journals (P7). Created empty by F00 and listed in AppModule; F10 fills it.
import { Inject, Module, type OnModuleInit } from '@nestjs/common';

import { AuditModule } from '../../../platform/audit/audit.module';
import { DB, type Db } from '../../../platform/db/db.module';
import { DocumentsModule } from '../../../platform/documents/documents.module';
import { DocumentsService } from '../../../platform/documents/documents.service';
import { SettingsModule } from '../../../platform/settings/settings.module';
import { ApprovalsModule } from '../../approvals/approvals.module';
import { ApprovalsService } from '../../approvals/requests.service';
import { LedgerModule } from '../../ledger/ledger.module';
import { GlPeriodsModule } from '../periods/gl-periods.module';
import { CloseCheckRegistry } from '../periods/close-check.registry';
import { GlManualJournalsCaller } from './gl-manual-journals.caller';
import { GlManualJournalsController } from './gl-manual-journals.controller';
import { GlManualJournalSubject } from './gl-manual-journal.subject';
import { GlManualJournalsService } from './gl-manual-journals.service';
import {
  drizzleManualJournalHeadLoader,
  ManualJournalDocumentOwnerPolicy,
} from './manual-journal-owner.policy';
import { pendingManualJournalsCheck } from './manual-journals.close-check';

@Module({
  imports: [
    AuditModule,
    ApprovalsModule,
    SettingsModule,
    LedgerModule,
    GlPeriodsModule,
    DocumentsModule,
  ],
  controllers: [GlManualJournalsController],
  providers: [GlManualJournalsCaller, GlManualJournalsService],
  exports: [GlManualJournalsService],
})
export class GlManualJournalsModule implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly approvals: ApprovalsService,
    private readonly journals: GlManualJournalsService,
    private readonly closeChecks: CloseCheckRegistry,
    private readonly documents: DocumentsService,
  ) {}

  onModuleInit(): void {
    this.approvals.registerSubject(new GlManualJournalSubject(this.journals));
    this.closeChecks.register(pendingManualJournalsCheck(this.journals));
    this.documents.registerOwner(
      new ManualJournalDocumentOwnerPolicy(drizzleManualJournalHeadLoader(this.db)),
    );
  }
}
