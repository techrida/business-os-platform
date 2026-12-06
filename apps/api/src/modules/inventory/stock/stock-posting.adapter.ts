// The real STOCK_POSTING_PORT adapter (P7 unit S22): hands Supply's posting events to Finance's ledger in the caller's
// transaction. recordPosting checks the event against the posting registry and the period; its errors pass through.
import type { PostingEventV2 } from '@bos/contracts';
import { Injectable } from '@nestjs/common';

import type { Actor, DbTransaction, TxScope } from '../../../platform/db/tx';
import { LedgerService } from '../../ledger/ledger.service';
import type { StockPostingPort } from '../ports/stock-posting.port';

@Injectable()
export class LedgerStockPostingAdapter implements StockPostingPort {
  constructor(private readonly ledger: LedgerService) {}

  async post(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    event: PostingEventV2,
  ): Promise<{ created: boolean; accountingDate: string }> {
    const result = await this.ledger.recordPosting(tx, scope, actor, event);
    return { created: result.created, accountingDate: result.accountingDate };
  }
}
