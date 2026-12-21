// Goods receipts into stock (P7 unit S26): the adapter behind STOCK_RECEIVING_PORT, over the stock ledger.
import { Module } from '@nestjs/common';

import { StockModule } from './stock.module';
import { StockReceivingAdapter } from './receiving.adapter';

@Module({
  imports: [StockModule],
  providers: [StockReceivingAdapter],
  exports: [StockReceivingAdapter],
})
export class StockReceivingModule {}
