// Contracts. Created empty by C00 so unit C14 adds no line to app.module.ts. Filled by C14: the contract routes
// (create, edit, submit, discard, revise, terminate, PDF link and retry) and the contract version's document owner
// policy on the API's DocumentsService. C15 later adds its providers and the CONTRACT_APPROVAL binding here.
import { Inject, Module, type OnModuleInit } from '@nestjs/common';

import { AuditModule } from '../../platform/audit/audit.module';
import { DB, type Db } from '../../platform/db/db.module';
import { DocumentsModule } from '../../platform/documents/documents.module';
import { DocumentsService } from '../../platform/documents/documents.service';
import { SettingsModule } from '../../platform/settings/settings.module';
import { DocumentTemplatesModule } from '../document-templates/document-templates.module';
import { ContractDocumentService } from './contract-document.service';
import { ContractVersionOwnerPolicy } from './contract-document.policy';
import { ContractDraftingService } from './contract-drafting.service';
import { ContractSubmitService } from './contract-submit.service';
import { ContractsController } from './contracts.controller';
import { ContractsCaller, CONTRACTS_CLOCK, ContractsService } from './contracts.service';

@Module({
  imports: [AuditModule, SettingsModule, DocumentsModule, DocumentTemplatesModule],
  controllers: [ContractsController],
  providers: [
    ContractsCaller,
    ContractsService,
    ContractDraftingService,
    ContractSubmitService,
    ContractDocumentService,
    { provide: CONTRACTS_CLOCK, useValue: () => new Date() },
  ],
  exports: [ContractsService],
})
export class ContractsModule implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly documents: DocumentsService,
  ) {}

  /** registerOwner throws on a duplicate, so this runs once, when the module starts. */
  onModuleInit(): void {
    this.documents.registerOwner(new ContractVersionOwnerPolicy(this.db));
  }
}
