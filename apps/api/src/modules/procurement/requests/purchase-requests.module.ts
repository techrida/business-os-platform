// Purchase requests module (P4 unit P1): the REST routes, the service, and the registration of the purchase_request
// approval subject. Imports ApprovalsModule (the engine and its notify and caller ports), AuditModule and
// SettingsModule (NumberingService, MoneyService); the database and authz are global. onDecided is only called
// from ApprovalsService.act, which is an API route, so the worker never needs the subject. It also serves the
// departments lookup of the purchase request form (P4 unit P2e), and the purchase_request document owner (files of
// a request, unit S01).
import { Inject, Module, type OnModuleInit } from '@nestjs/common';

import { AuditModule } from '../../../platform/audit/audit.module';
import { DB, type Db } from '../../../platform/db/db.module';
import { DocumentsModule } from '../../../platform/documents/documents.module';
import { DocumentsService } from '../../../platform/documents/documents.service';
import { SettingsModule } from '../../../platform/settings/settings.module';
import { CommentsModule } from '../../comments/comments.module';
import { CommentsService } from '../../comments/comments.service';
import { SearchModule } from '../../search/search.module';
import { SearchService } from '../../search/search.service';
import { ApprovalsModule } from '../../approvals/approvals.module';
import { ApprovalsService } from '../../approvals/requests.service';
import { CostCentersController } from './cost-centers.controller';
import { CostCentersService } from './cost-centers.service';
import { DepartmentsController } from './departments.controller';
import { DepartmentsService } from './departments.service';
import { PurchaseRequestAttachmentsController } from './pr-attachments.controller';
import { PurchaseRequestAttachmentsService } from './pr-attachments.service';
import {
  drizzlePurchaseRequestHeadLoader,
  PurchaseRequestOwnerPolicy,
} from './purchase-request-owner.policy';
import { PurchaseRequestCommentSubject } from './purchase-request.comment-subject';
import { purchaseRequestSearchProvider } from './purchase-request.search-provider';
import { PurchaseRequestSubject } from './purchase-request.subject';
import { PurchaseRequestsCaller } from './purchase-requests.caller';
import { PurchaseRequestsController } from './purchase-requests.controller';
import { PurchaseRequestsService } from './purchase-requests.service';

@Module({
  imports: [
    ApprovalsModule,
    AuditModule,
    DocumentsModule,
    SettingsModule,
    CommentsModule,
    SearchModule,
  ],
  controllers: [
    PurchaseRequestsController,
    PurchaseRequestAttachmentsController,
    DepartmentsController,
    CostCentersController,
  ],
  providers: [
    PurchaseRequestsService,
    PurchaseRequestAttachmentsService,
    PurchaseRequestsCaller,
    DepartmentsService,
    CostCentersService,
  ],
  exports: [PurchaseRequestsService],
})
export class PurchaseRequestsModule implements OnModuleInit {
  constructor(
    private readonly approvals: ApprovalsService,
    private readonly documents: DocumentsService,
    private readonly comments: CommentsService,
    private readonly search: SearchService,
    @Inject(DB) private readonly db: Db,
  ) {}

  /** The registry throws on a duplicate, so this runs once, when the module starts. */
  onModuleInit(): void {
    this.approvals.registerSubject(new PurchaseRequestSubject());
    this.documents.registerOwner(
      new PurchaseRequestOwnerPolicy(drizzlePurchaseRequestHeadLoader(this.db)),
    );
    this.comments.registerSubject(new PurchaseRequestCommentSubject());
    this.search.registerProvider(purchaseRequestSearchProvider);
  }
}
