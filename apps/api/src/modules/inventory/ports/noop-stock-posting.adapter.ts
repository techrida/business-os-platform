// Default STOCK_POSTING_PORT adapter (P7 S00): checks the event and records nothing until S22 binds the ledger.
import { Injectable } from '@nestjs/common';

import type { Actor, DbTransaction, TxScope } from '../../../platform/db/tx';
import type { PostingEventV2, StockPostingPort } from './stock-posting.port';

@Injectable()
export class NoopStockPostingAdapter implements StockPostingPort {
  post(
    _tx: DbTransaction,
    _scope: TxScope,
    _actor: Actor,
    _event: PostingEventV2,
  ): Promise<{ created: boolean; accountingDate: string }> {
    return Promise.reject(new Error('not implemented'));
  }
}
