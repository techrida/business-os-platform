import {
  STOCK_ADJUSTMENT_REASON_LABEL,
  STOCK_ADJUSTMENT_SOURCE_LABEL,
  type StockAdjustmentReasonCode,
  type StockAdjustmentStatus,
  type StockAdjustmentView,
  type StockOpeningCase,
} from '@bos/contracts';

import type { BadgeTone } from '@/app/(app)/procurement/orders/_lib/model';

export { STOCK_ADJUSTMENT_REASON_LABEL, STOCK_ADJUSTMENT_SOURCE_LABEL };

export const ADJUSTMENTS_PATH = '/inventory/adjustments';
export const NO_STOCK_ACCESS = 'Your roles do not include stock.';
export const NO_ADJUSTMENT_ACCESS =
  'Writing a stock adjustment is for the accounts team. Ask an administrator if you need it.';

export const STOCK_ADJUSTMENT_STATUS_LABEL: Readonly<Record<StockAdjustmentStatus, string>> = {
  draft: 'Draft',
  pending_approval: 'Waiting for approval',
  approved: 'Approved',
  rejected: 'Rejected',
  discarded: 'Discarded',
};

export const STOCK_OPENING_CASE_LABEL: Readonly<Record<StockOpeningCase, string>> = {
  billed_expensed: 'Billed and already expensed',
  billed_before_books: 'Billed before the books started',
  unbilled: 'Not billed yet, in stock',
  unbilled_used: 'Not billed yet, already used',
};

/** Badge tone per status, with the words of `names/supply/ui.md` section 5. */
export function statusTone(status: StockAdjustmentStatus): BadgeTone {
  switch (status) {
    case 'pending_approval':
      return 'warning';
    case 'approved':
      return 'success';
    case 'rejected':
      return 'error';
    case 'draft':
    case 'discarded':
      return 'neutral';
  }
}

export function adjustmentHeading(view: Pick<StockAdjustmentView, 'number'>): string {
  return view.number === null ? 'Draft adjustment' : `Adjustment ${view.number}`;
}

/** `3.0000` reads `3`, `-1.5000` reads `-1.5`, and anything not a decimal is left as it came. */
export function quantityText(value: string): string {
  if (!/^-?\d+(\.\d+)?$/.test(value)) return value;
  const trimmed = value.includes('.') ? value.replace(/0+$/, '').replace(/\.$/, '') : value;
  return /^-0+$/.test(trimmed) ? '0' : trimmed;
}

/** The whole-units count of a quantity string, or 0 when it is not a whole number (serial-entry rows). */
export function serialCount(quantity: string): number {
  const parsed = /^\d+(?:\.\d+)?$/.test(quantity) ? Number(quantity) : Number.NaN;
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : 0;
}

/**
 * A line that changes money in the books but moves no stock: a landed cost, and goods not billed and already used.
 * Such a line has no place, serials or quantity; the person enters only its value.
 */
export function isValueOnly(
  reasonCode: StockAdjustmentReasonCode,
  openingCase: StockOpeningCase | null | undefined,
): boolean {
  return (
    reasonCode === 'landed_cost' ||
    (reasonCode === 'opening_balance' && openingCase === 'unbilled_used')
  );
}

/** Reasons whose person-typed amount is a write-off and goes to the API negative. */
export const WRITE_OFF_REASONS: ReadonlySet<StockAdjustmentReasonCode> = new Set([
  'damage',
  'loss',
  'scrap',
]);

/** Which way a typed quantity moves the stock; `none` for a value-only line. */
export function movementDirection(
  reasonCode: StockAdjustmentReasonCode,
  openingCase: StockOpeningCase | null | undefined,
  typedQuantity: string,
): 'increase' | 'decrease' | 'none' {
  if (isValueOnly(reasonCode, openingCase)) return 'none';
  if (WRITE_OFF_REASONS.has(reasonCode)) return 'decrease';
  if (reasonCode === 'found' || reasonCode === 'opening_balance') return 'increase';
  const value = Number(typedQuantity);
  if (!Number.isFinite(value) || value === 0) return 'none';
  return value > 0 ? 'increase' : 'decrease';
}
