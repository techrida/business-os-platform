// PO acknowledgement (unit S07): staff routes, the shared service the vendor portal calls, and the document owner type
// of a staff-recorded proof.
import { Inject, Module, type OnModuleInit } from '@nestjs/common';

import { AuditModule } from '../../../../platform/audit/audit.module';
import { ApprovalsModule } from '../../../approvals/approvals.module';
import { DB, type Db } from '../../../../platform/db/db.module';
import { DocumentsModule } from '../../../../platform/documents/documents.module';
import { DocumentsService } from '../../../../platform/documents/documents.service';
import { NotifyModule } from '../../../../platform/notify/notify.module';
import { PurchaseOrdersCaller } from '../purchase-orders.caller';
import { PoAcknowledgementOwnerPolicy } from './po-acknowledgement-owner.policy';
import { PoAcknowledgementController } from './po-acknowledgement.controller';
import { PoAcknowledgementService } from './po-acknowledgement.service';

@Module({
  imports: [DocumentsModule, AuditModule, NotifyModule, ApprovalsModule],
  controllers: [PoAcknowledgementController],
  providers: [PoAcknowledgementService, PurchaseOrdersCaller],
  exports: [PoAcknowledgementService],
})
export class PoAcknowledgementModule implements OnModuleInit {
  constructor(
    private readonly documents: DocumentsService,
    @Inject(DB) private readonly db: Db,
  ) {}

  onModuleInit(): void {
    this.documents.registerOwner(new PoAcknowledgementOwnerPolicy(this.db));
  }
}
