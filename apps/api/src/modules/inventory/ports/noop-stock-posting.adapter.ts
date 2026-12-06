// Default STOCK_POSTING_PORT adapter (P7 S00): checks the event and records nothing until S22 binds the ledger.
import { DecimalString } from '@bos/contracts';
import { Injectable } from '@nestjs/common';

import type { Actor, DbTransaction, TxScope } from '../../../platform/db/tx';
import {
  STOCK_POSTING_EVENT_TYPES,
  type PostingEventV2,
  type StockPostingPort,
} from './stock-posting.port';

function isPositiveDecimal(value: string): boolean {
  return DecimalString.safeParse(value).success && !value.startsWith('-') && /[1-9]/.test(value);
}

@Injectable()
export class NoopStockPostingAdapter implements StockPostingPort {
  post(
    _tx: DbTransaction,
    _scope: TxScope,
    _actor: Actor,
    event: PostingEventV2,
  ): Promise<{ created: boolean; accountingDate: string }> {
    if (!(STOCK_POSTING_EVENT_TYPES as readonly string[]).includes(event.eventType)) {
      return Promise.reject(new Error(`Unknown stock posting event type: ${event.eventType}`));
    }
    for (const c of event.components) {
      if (!isPositiveDecimal(c.amount) || !isPositiveDecimal(c.amountNpr)) {
        return Promise.reject(
          new Error(`Stock posting amounts must be positive decimals: ${c.key}`),
        );
      }
    }
    return Promise.resolve({ created: false, accountingDate: event.accountingDate });
  }
}
