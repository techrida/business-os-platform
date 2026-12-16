// Finance module of modules/bank/statements (P7). Created empty by F00 and listed in AppModule; F18 fills it.
import { Inject, Module, type OnModuleInit } from '@nestjs/common';

import { AuditModule } from '../../../platform/audit/audit.module';
import { DB, type Db } from '../../../platform/db/db.module';
import { DocumentsModule } from '../../../platform/documents/documents.module';
import { DocumentsService } from '../../../platform/documents/documents.service';
import {
  BankStatementDocumentOwnerPolicy,
  drizzleBankAccountHeadLoader,
} from './bank-statement-owner.policy';
import { BankStatementsCaller } from './bank-statements.caller';
import { BankStatementsController } from './bank-statements.controller';
import { BankStatementsService } from './bank-statements.service';

@Module({
  imports: [AuditModule, DocumentsModule],
  controllers: [BankStatementsController],
  providers: [BankStatementsCaller, BankStatementsService],
})
export class BankStatementsModule implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly documents: DocumentsService,
  ) {}

  onModuleInit(): void {
    this.documents.registerOwner(
      new BankStatementDocumentOwnerPolicy(drizzleBankAccountHeadLoader(this.db)),
    );
  }
}
