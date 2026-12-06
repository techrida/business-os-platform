// Finance module of modules/payouts (P7). Created empty by F00 and listed in AppModule; F11 fills it with payments
// made to vendors: the routes, the service, the read side, the proof owner policy and the vendor payee handler.
import { Inject, Module, type OnModuleInit } from '@nestjs/common';

import { AuditModule } from '../../platform/audit/audit.module';
import { DB, type Db } from '../../platform/db/db.module';
import { DocumentsModule } from '../../platform/documents/documents.module';
import { DocumentsService } from '../../platform/documents/documents.service';
import { EventsModule } from '../../platform/events/events.module';
import { NotifyModule } from '../../platform/notify/notify.module';
import { SettingsModule } from '../../platform/settings/settings.module';
import { LedgerModule } from '../ledger/ledger.module';
import {
  drizzlePayoutHeadLoader,
  drizzlePayoutProofFrozen,
  PayoutDocumentOwnerPolicy,
} from './payout-owner.policy';
import { PayoutReadService } from './payout-read.service';
import { PayoutsCaller } from './payouts.caller';
import { PayoutsController } from './payouts.controller';
import { PayoutsService } from './payouts.service';
import { VendorPayeeHandler } from './vendor-payee.handler';

@Module({
  imports: [AuditModule, DocumentsModule, EventsModule, LedgerModule, NotifyModule, SettingsModule],
  controllers: [PayoutsController],
  providers: [PayoutsService, PayoutReadService, PayoutsCaller, VendorPayeeHandler],
  exports: [PayoutsService, PayoutReadService],
})
export class PayoutsModule implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly documents: DocumentsService,
    private readonly payouts: PayoutsService,
    private readonly vendor: VendorPayeeHandler,
  ) {}

  onModuleInit(): void {
    this.documents.registerOwner(
      new PayoutDocumentOwnerPolicy(
        drizzlePayoutHeadLoader(this.db),
        drizzlePayoutProofFrozen(this.db),
      ),
    );
    this.payouts.registerPayeeHandler(this.vendor);
  }
}
