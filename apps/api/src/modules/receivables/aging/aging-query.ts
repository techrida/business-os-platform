// The aging reads (C19): open receivable debits as of a Kathmandu day, with the project of their invoice, and the
// promises to pay on still-open invoices. One statement each, scoped to the acting entity.
import type { Currency } from '@bos/contracts';

import type { DbTransaction, TxScope } from '../../../platform/db/tx';
import type { AgingItem, AgingPromise } from '../receivables.rules';

export interface AgingRead {
  /** The as-of day, `YYYY-MM-DD`. */
  asOf: string;
  /** True when `asOf` is the Kathmandu today: the read then equals open_item_balances exactly. */
  isToday: boolean;
  customerId?: string;
  currency?: Currency;
  /** Already trimmed and at least MIN_SEARCH_LENGTH long. */
  search?: string;
}

export async function readAgingItems(
  _tx: DbTransaction,
  _scope: TxScope,
  _read: AgingRead,
): Promise<AgingItem[]> {
  throw new Error('not implemented');
}

export async function readAgingPromises(
  _tx: DbTransaction,
  _scope: TxScope,
): Promise<AgingPromise[]> {
  throw new Error('not implemented');
}
