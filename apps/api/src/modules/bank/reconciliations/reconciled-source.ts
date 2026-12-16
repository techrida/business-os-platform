import type { DbTransaction, TxScope } from '../../../platform/db/tx';

/** Journal source type of each payee kind's payout (names/finance/keys.md 7b). */
export const PAYOUT_SOURCE_TYPES: Readonly<Record<string, string>> = {
  vendor: 'vendor_payment',
  employee: 'employee_payout',
  tax_authority: 'tax_payout',
};

export function isSourceReconciled(
  _tx: DbTransaction,
  _scope: TxScope,
  _source: { sourceType: string; sourceId: string },
): Promise<boolean> {
  throw new Error('not implemented');
}

export function reconciledJournalLineIds(
  _tx: DbTransaction,
  _scope: TxScope,
  _journalLineIds: readonly string[],
): Promise<Set<string>> {
  throw new Error('not implemented');
}

export function lastReconciledOn(
  _tx: DbTransaction,
  _scope: TxScope,
  _bankAccountIds: readonly string[],
): Promise<Map<string, string>> {
  throw new Error('not implemented');
}
