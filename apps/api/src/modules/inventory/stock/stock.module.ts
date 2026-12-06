// Stock ledger (P7 unit S22): the single writer of stock movements, reservations and batches; the posting adapter
// over Finance's ledger; the category link owner for Finance's links tab. Controller-free (R-10): the worker loads it
// through InventoryPortsModule.
import { Module } from '@nestjs/common';

import { LedgerModule } from '../../ledger/ledger.module';
import { StockLedgerService } from './stock-ledger.service';
import { LedgerStockPostingAdapter } from './stock-posting.adapter';

@Module({
  imports: [LedgerModule],
  providers: [StockLedgerService, LedgerStockPostingAdapter],
  exports: [StockLedgerService, LedgerStockPostingAdapter],
})
export class StockModule {}
