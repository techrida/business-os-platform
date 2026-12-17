import { Inject, Module, type OnModuleInit } from '@nestjs/common';

import { AuditModule } from '../../../platform/audit/audit.module';
import { DB, type Db } from '../../../platform/db/db.module';
import { DocumentsModule } from '../../../platform/documents/documents.module';
import { DocumentsService } from '../../../platform/documents/documents.service';
import { NotifyModule } from '../../../platform/notify/notify.module';
import { GlEngineModule } from '../../gl/engine/gl-engine.module';
import { CloseCheckRegistry } from '../../gl/periods/close-check.registry';
import { GlPeriodsModule } from '../../gl/periods/gl-periods.module';
import { LedgerModule } from '../../ledger/ledger.module';
import { PayoutsModule } from '../../payouts/payouts.module';
import { PayoutsService } from '../../payouts/payouts.service';
import { TaxAuthorityPayeeHandler } from './tax-authority-payee.handler';
import {
  TaxPaymentDocumentOwnerPolicy,
  TaxReturnDocumentOwnerPolicy,
  drizzleTaxReturnHeadLoader,
} from './tax-return-owner.policy';
import { TaxReturnReader } from './tax-return.reader';
import { TaxPaymentsService } from './tax-payments.service';
import { TaxReturnsCaller } from './tax-returns.caller';
import { TaxReturnsController } from './tax-returns.controller';
import { TaxReturnsService } from './tax-returns.service';
import { vatReturnCloseCheck } from './vat-return-close-check';

@Module({
  imports: [
    AuditModule,
    DocumentsModule,
    NotifyModule,
    LedgerModule,
    GlEngineModule,
    GlPeriodsModule,
    PayoutsModule,
  ],
  controllers: [TaxReturnsController],
  providers: [
    TaxReturnsService,
    TaxPaymentsService,
    TaxReturnReader,
    TaxReturnsCaller,
    TaxAuthorityPayeeHandler,
  ],
})
export class TaxReturnsModule implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly documents: DocumentsService,
    private readonly payouts: PayoutsService,
    private readonly handler: TaxAuthorityPayeeHandler,
    private readonly checks: CloseCheckRegistry,
  ) {}
  onModuleInit(): void {
    this.payouts.registerPayeeHandler(this.handler);
    this.documents.registerOwner(
      new TaxReturnDocumentOwnerPolicy(drizzleTaxReturnHeadLoader(this.db)),
    );
    this.documents.registerOwner(new TaxPaymentDocumentOwnerPolicy());
    this.checks.register(vatReturnCloseCheck());
  }
}
