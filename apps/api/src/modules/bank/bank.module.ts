import { Module } from '@nestjs/common';

import { AuditModule } from '../../platform/audit/audit.module';
import { NotifyModule } from '../../platform/notify/notify.module';
import { SettingsModule } from '../../platform/settings/settings.module';
import { LedgerModule } from '../ledger/ledger.module';
import { PaymentsModule } from '../payments/payments.module';
import { PayoutsModule } from '../payouts/payouts.module';
import { BankLedgerModule } from './bank-ledger.module';
import { BankController } from './bank.controller';
import { BankCaller } from './bank.caller';
import { BankEntriesService } from './bank-entries.service';
import { BankBookService } from './bank-book.service';
import { CashAccountsController } from './cash-accounts.controller';
import { CashAccountsService } from './cash-accounts.service';
import { ChequesService } from './cheques.service';
import { ReceiptDepositsController } from './receipt-deposits.controller';
import { ReceiptDepositsService } from './receipt-deposits.service';

@Module({
  imports: [
    AuditModule,
    LedgerModule,
    NotifyModule,
    SettingsModule,
    PaymentsModule,
    PayoutsModule,
    BankLedgerModule,
  ],
  controllers: [CashAccountsController, BankController, ReceiptDepositsController],
  providers: [
    BankCaller,
    CashAccountsService,
    BankEntriesService,
    ChequesService,
    BankBookService,
    ReceiptDepositsService,
  ],
})
export class BankModule {}
