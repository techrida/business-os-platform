import { Inject, Injectable } from '@nestjs/common';

import type { Actor, DbTransaction, TxScope } from '../../../platform/db/tx';
import { STOCK_POSTING_PORT, type StockPostingPort } from '../ports/stock-posting.port';
import type {
  StockReceiptInput,
  StockReceiptReversalInput,
  StockReceivingPort,
} from '../ports/stock-receiving.port';
import { StockLedgerService } from './stock-ledger.service';

@Injectable()
export class StockReceivingAdapter implements StockReceivingPort {
  constructor(
    private readonly ledger: StockLedgerService,
    @Inject(STOCK_POSTING_PORT) private readonly posting: StockPostingPort,
  ) {}

  postReceipt(
    _tx: DbTransaction,
    _scope: TxScope,
    _actor: Actor,
    _input: StockReceiptInput,
  ): Promise<void> {
    throw new Error('not implemented');
  }

  postReceiptReversal(
    _tx: DbTransaction,
    _scope: TxScope,
    _actor: Actor,
    _input: StockReceiptReversalInput,
  ): Promise<void> {
    throw new Error('not implemented');
  }
}
