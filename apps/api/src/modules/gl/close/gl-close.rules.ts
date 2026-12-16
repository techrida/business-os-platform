import type { CloseCheckResult, PeriodCloseItemKey } from '@bos/contracts';

export const CLOSE_ITEM_LABELS: Readonly<Record<PeriodCloseItemKey, string>> = {
  unposted_events: 'Documents not yet in the books',
  posting_exceptions: 'Posting exceptions',
  pending_manual_journals: 'Manual journals waiting for approval',
  bank_reconciliations: 'Bank accounts not reconciled',
  ar_tie_out: 'Receivables agree with the ledger',
  ap_tie_out: 'Payables agree with the ledger',
  vat_return_prepared: 'VAT return prepared',
  payroll_run_locked: 'Payroll run locked',
  depreciation_posted: 'Depreciation posted',
  revaluation_posted: 'Currency revaluation posted',
  inventory: 'Stock agrees with the ledger',
};

export function isWaivable(key: PeriodCloseItemKey): boolean {
  void key;
  throw new Error('not implemented');
}

export interface CloseItemState {
  state: 'open' | 'done' | 'waived';
  checkResult: CloseCheckResult;
  checkInstalled: boolean;
}

export function itemBlocksHardClose(item: CloseItemState): 'missing' | 'open' | 'failing' | null {
  void item;
  throw new Error('not implemented');
}

export function canHardClose(periodStatus: string, items: readonly CloseItemState[]): boolean {
  void periodStatus;
  void items;
  throw new Error('not implemented');
}

export function sameResult(a: unknown, b: CloseCheckResult): boolean {
  void a;
  void b;
  throw new Error('not implemented');
}

export interface YearComponentInput {
  glAccountId: string;
  netNpr: string;
}

export function yearCloseComponents(rows: readonly YearComponentInput[]): {
  key: 'income_close' | 'expense_close';
  amount: string;
  amountNpr: string;
  link: { ownerType: 'gl_account'; ownerId: string };
}[] {
  void rows;
  throw new Error('not implemented');
}
