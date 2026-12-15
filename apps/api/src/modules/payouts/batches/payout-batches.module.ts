// Finance module of modules/payouts/batches (P7). Created empty by F00 and listed in AppModule; F14 fills it.
import { Inject, Module, type OnModuleInit } from '@nestjs/common';

import { AuditModule } from '../../../platform/audit/audit.module';
import { DB, type Db } from '../../../platform/db/db.module';
import { DocumentsModule } from '../../../platform/documents/documents.module';
import { DocumentsService } from '../../../platform/documents/documents.service';
import { NotifyModule } from '../../../platform/notify/notify.module';
import { SettingsModule } from '../../../platform/settings/settings.module';
import { CompanyAccountsModule } from '../../company-accounts/company-accounts.module';
import { LedgerModule } from '../../ledger/ledger.module';
import { PayoutsCaller } from '../payouts.caller';
import { PayoutsModule } from '../payouts.module';
import {
  drizzlePayoutBatchHeadLoader,
  PayoutBatchDocumentOwnerPolicy,
} from './payout-batch-owner.policy';
import { PayoutBatchesController } from './payout-batches.controller';
import { PayoutBatchesService } from './payout-batches.service';

@Module({
  imports: [
    AuditModule,
    CompanyAccountsModule,
    DocumentsModule,
    LedgerModule,
    NotifyModule,
    PayoutsModule,
    SettingsModule,
  ],
  controllers: [PayoutBatchesController],
  providers: [PayoutBatchesService, PayoutsCaller],
  exports: [PayoutBatchesService],
})
export class PayoutBatchesModule implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly documents: DocumentsService,
  ) {}

  onModuleInit(): void {
    this.documents.registerOwner(
      new PayoutBatchDocumentOwnerPolicy(drizzlePayoutBatchHeadLoader(this.db)),
    );
  }
}
