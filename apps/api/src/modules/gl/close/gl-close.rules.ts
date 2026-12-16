import type { CloseCheckResult, PeriodCloseItemKey } from '@bos/contracts';
import { NOT_WAIVABLE_CLOSE_ITEM_KEYS } from '@bos/contracts';
import { moneyToString, parseMoney } from '@bos/money-rules';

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
  return !(NOT_WAIVABLE_CLOSE_ITEM_KEYS as readonly PeriodCloseItemKey[]).includes(key);
}

export interface CloseItemState {
  state: 'open' | 'done' | 'waived';
  checkResult: CloseCheckResult;
  checkInstalled: boolean;
}

export function itemBlocksHardClose(item: CloseItemState): 'missing' | 'open' | 'failing' | null {
  if (!item.checkInstalled) return 'missing';
  if (item.state === 'open') return 'open';
  if (item.state === 'done' && item.checkResult.ok === false) return 'failing';
  return null;
}

export function canHardClose(periodStatus: string, items: readonly CloseItemState[]): boolean {
  return (
    periodStatus === 'soft_closed' && items.every((item) => itemBlocksHardClose(item) === null)
  );
}

export function sameResult(a: unknown, b: CloseCheckResult): boolean {
  if (typeof a !== 'object' || a === null) return false;
  const r = a as Partial<CloseCheckResult>;
  return (
    r.ok === b.ok &&
    r.blockers === b.blockers &&
    r.detail === b.detail &&
    (r.link ?? null) === (b.link ?? null) &&
    (r.notApplicable ?? false) === (b.notApplicable ?? false)
  );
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
  const parts: {
    key: 'income_close' | 'expense_close';
    amount: string;
    amountNpr: string;
    link: { ownerType: 'gl_account'; ownerId: string };
  }[] = [];
  const ordered = [...rows].sort((a, b) =>
    a.glAccountId < b.glAccountId ? -1 : a.glAccountId > b.glAccountId ? 1 : 0,
  );
  for (const row of ordered) {
    const net = parseMoney(row.netNpr);
    if (net.isZero()) continue;
    const amount = moneyToString(net.isNegative() ? net.negated() : net);
    parts.push({
      key: net.isNegative() ? 'income_close' : 'expense_close',
      amount,
      amountNpr: amount,
      link: { ownerType: 'gl_account', ownerId: row.glAccountId },
    });
  }
  return parts;
}
