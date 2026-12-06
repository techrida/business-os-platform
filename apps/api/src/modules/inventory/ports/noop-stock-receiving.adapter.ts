// Default STOCK_RECEIVING_PORT adapter (P7 S00): a goods receipt changes no stock until S26 binds the real one.
import { Injectable } from '@nestjs/common';

import type { Actor, DbTransaction, TxScope } from '../../../platform/db/tx';
import type {
  StockReceiptInput,
  StockReceiptReversalInput,
  StockReceivingPort,
} from './stock-receiving.port';

@Injectable()
export class NoopStockReceivingAdapter implements StockReceivingPort {
  postReceipt(
    _tx: DbTransaction,
    _scope: TxScope,
    _actor: Actor,
    _input: StockReceiptInput,
  ): Promise<void> {
    return Promise.reject(new Error('not implemented'));
  }

  postReceiptReversal(
    _tx: DbTransaction,
    _scope: TxScope,
    _actor: Actor,
    _input: StockReceiptReversalInput,
  ): Promise<void> {
    return Promise.reject(new Error('not implemented'));
  }
}
