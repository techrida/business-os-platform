// Sourcing module (P4 unit P2): RFQ, quotation, comparison, recommendation and commitment routes, and the
// registration of the pr_commitment approval subject and the `rfq` document owner (files shared with invited vendors,
// unit S03). onDecided runs only from ApprovalsService.act (an API route), so the worker never needs the subject.
import { Inject, Module, type OnModuleInit } from '@nestjs/common';

import { AuditModule } from '../../../platform/audit/audit.module';
import { DB, type Db } from '../../../platform/db/db.module';
import { DocumentsModule } from '../../../platform/documents/documents.module';
import { DocumentsService } from '../../../platform/documents/documents.service';
import { NumberingService } from '../../../platform/settings/numbering.service';
import { SettingsModule } from '../../../platform/settings/settings.module';
import { ApprovalsModule } from '../../approvals/approvals.module';
import { ApprovalsService } from '../../approvals/requests.service';
import { PurchaseRequestsCaller } from '../requests/purchase-requests.caller';
import { VendorNoticesModule } from '../vendor-notices.module';
import { PrCommitmentSubject } from './pr-commitment.subject';
import { RfqAttachmentsController } from './rfq-attachments.controller';
import { RfqAttachmentsService } from './rfq-attachments.service';
import { drizzleRfqHeadLoader, RfqOwnerPolicy } from './rfq-owner.policy';
import { SourcingController } from './sourcing.controller';
import { SourcingService } from './sourcing.service';

@Module({
  imports: [ApprovalsModule, AuditModule, DocumentsModule, SettingsModule, VendorNoticesModule],
  controllers: [SourcingController, RfqAttachmentsController],
  providers: [SourcingService, RfqAttachmentsService, PurchaseRequestsCaller],
  exports: [SourcingService],
})
export class SourcingModule implements OnModuleInit {
  constructor(
    private readonly approvals: ApprovalsService,
    private readonly numbering: NumberingService,
    private readonly documents: DocumentsService,
    @Inject(DB) private readonly db: Db,
  ) {}

  /** The registries throw on a duplicate, so this runs once, when the module starts. */
  onModuleInit(): void {
    this.approvals.registerSubject(new PrCommitmentSubject(this.numbering));
    this.documents.registerOwner(new RfqOwnerPolicy(drizzleRfqHeadLoader(this.db)));
  }
}
