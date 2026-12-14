import type { AdvanceLedgerEntryKind, AdvanceLedgerSourceType } from '@bos/contracts';
import { advanceLedgerEntries, travelAdvances } from '@bos/db';

import type { TxScope } from '../../../platform/db/tx';
import type { DbTransaction } from '../../../platform/db/db.module';

export interface LedgerWrite {
  advanceId: string;
  entryKind: AdvanceLedgerEntryKind;
  amountNpr: string;
  sourceType: AdvanceLedgerSourceType;
  sourceId: string;
  entryDate: string;
  note?: string | null;
  createdBy?: string | null;
  id?: string;
}

export async function writeLedgerEntry(
  _tx: DbTransaction,
  _scope: TxScope,
  _write: LedgerWrite,
): Promise<typeof advanceLedgerEntries.$inferSelect | null> {
  throw new Error('not implemented');
}

export async function lockAdvance(
  _tx: DbTransaction,
  _scope: TxScope,
  _advanceId: string,
): Promise<{ row: typeof travelAdvances.$inferSelect; outstandingNpr: string } | null> {
  throw new Error('not implemented');
}

export async function settleIfCleared(
  _tx: DbTransaction,
  _scope: TxScope,
  _advanceId: string,
  _now: Date,
): Promise<boolean> {
  throw new Error('not implemented');
}
