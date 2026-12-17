// Contracts. Created empty by C00 so unit C14 adds no line to app.module.ts. Filled by C14: the contract routes
// (create, edit, submit, discard, revise, terminate, PDF link and retry) and the contract version's document owner
// policy on the API's DocumentsService. C15: approval subject and port, comment subject, search provider.
import { Inject, Module, type OnModuleInit } from '@nestjs/common';

import { AuditModule } from '../../platform/audit/audit.module';
import { AuditService } from '../../platform/audit/audit.service';
import { AuthModule } from '../../platform/auth/auth.module';
import { STEP_UP_MAX_AGE_SECONDS, stepUpMaxAgeFromEnv } from '../../platform/auth/step-up';
import { CoreConfig } from '../../platform/config/config';
import { CryptoModule } from '../../platform/crypto/crypto.module';
import { DB, type Db } from '../../platform/db/db.module';
import { DocumentsModule } from '../../platform/documents/documents.module';
import { DocumentsService } from '../../platform/documents/documents.service';
import { SettingsModule } from '../../platform/settings/settings.module';
import { NotifyModule } from '../../platform/notify/notify.module';
import { ApprovalsModule } from '../approvals/approvals.module';
import { ApprovalsService } from '../approvals/requests.service';
import { CommentsModule } from '../comments/comments.module';
import { CommentsService } from '../comments/comments.service';
import { DocumentTemplatesModule } from '../document-templates/document-templates.module';
import { SearchModule } from '../search/search.module';
import { SearchService } from '../search/search.service';
import { ContractApprovalService } from './approval/contract-approval.service';
import { ContractVersionSubject } from './approval/contract-version.subject';
import { CONTRACT_APPROVAL } from './contract-approval.port';
import { ContractCommentSubject } from './contract.comment-subject';
import { CONTRACT_SEARCH } from './contract.search-provider';
import { ContractDocumentService } from './contract-document.service';
import { ContractVersionOwnerPolicy } from './contract-document.policy';
import { ContractDraftingService } from './contract-drafting.service';
import { ContractSubmitService } from './contract-submit.service';
import { ContractsController } from './contracts.controller';
import { ContractsCaller, CONTRACTS_CLOCK, ContractsService } from './contracts.service';
import { InAppESign } from './esign/in-app-esign';
import { CONTRACT_SIGNED_HOOK } from './esign/esign.adapter';
import { SignatureRequestsController } from './esign/signature-requests.controller';
import { SignatureRequestsService } from './esign/signature-requests.service';
import { ContractSignerOwnerPolicy } from './esign/signer-owner.policy';
import { PortalContractSignController } from './esign/portal-contract-sign.controller';
import { PortalContractSignService } from './esign/portal-contract-sign.service';
import { SIGNING_CODE_MAILER, signingCodeMailerFactory } from './esign/signing-code';
import { PortalContractsController } from './links/portal-contracts.controller';
import { PortalContractsService } from './links/portal-contracts.service';
import { ContractLinksService } from './links/contract-links.service';
import { PortalCaller } from '../portal/portal.caller';

@Module({
  imports: [
    AuditModule,
    SettingsModule,
    DocumentsModule,
    DocumentTemplatesModule,
    ApprovalsModule,
    CommentsModule,
    SearchModule,
    NotifyModule,
    CryptoModule,
    AuthModule,
  ],
  controllers: [
    ContractsController,
    SignatureRequestsController,
    PortalContractSignController,
    PortalContractsController,
  ],
  providers: [
    ContractsCaller,
    ContractsService,
    InAppESign,
    SignatureRequestsService,
    ContractLinksService,
    { provide: CONTRACT_SIGNED_HOOK, useExisting: ContractLinksService },
    PortalContractSignService,
    PortalContractsService,
    PortalCaller,
    ContractDraftingService,
    ContractSubmitService,
    ContractDocumentService,
    ContractApprovalService,
    { provide: CONTRACT_APPROVAL, useExisting: ContractApprovalService },
    { provide: CONTRACTS_CLOCK, useValue: () => new Date() },
    {
      provide: SIGNING_CODE_MAILER,
      inject: [CoreConfig],
      useFactory: signingCodeMailerFactory,
    },
    {
      provide: STEP_UP_MAX_AGE_SECONDS,
      useFactory: () => stepUpMaxAgeFromEnv(process.env.STEP_UP_MAX_AGE_SECONDS),
    },
  ],
  exports: [ContractsService],
})
export class ContractsModule implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly documents: DocumentsService,
    private readonly approvals: ApprovalsService,
    private readonly comments: CommentsService,
    private readonly search: SearchService,
    private readonly audit: AuditService,
  ) {}

  /** registerOwner throws on a duplicate, so this runs once, when the module starts. */
  onModuleInit(): void {
    this.documents.registerOwner(new ContractVersionOwnerPolicy(this.db));
    this.documents.registerOwner(new ContractSignerOwnerPolicy(this.db));
    this.approvals.registerSubject(new ContractVersionSubject(this.audit));
    this.comments.registerSubject(new ContractCommentSubject());
    this.search.registerProvider(CONTRACT_SEARCH);
  }
}
