// Shared helpers of the as-built posting loaders (P7 unit F07): the stored-date precedence and the two
// money shapes every loader hands the engine.
import { Dec } from '@bos/money-rules';

import type { PostingEventRow } from '../../ledger/ledger.service';

/** The stored accounting date when the row has one (F05 and later), else the date the loader derives. */
export function dateOf(event: PostingEventRow, derived: string): string {
  return event.accountingDate ?? derived;
}

/** True when the decimal string is above zero. */
export function positive(value: string | Dec): boolean {
  return new Dec(value).gt(0);
}

/** Two decimals, as `payments.service.ts:169-171` (`money2`). */
export function money2(value: string | Dec): string {
  return new Dec(value).toFixed(2);
}
