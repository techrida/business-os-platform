import {
  STOCK_ADJUSTMENT_REASON_LABEL,
  STOCK_ADJUSTMENT_SOURCE_LABEL,
  type StockAdjustmentReasonCode,
  type StockAdjustmentStatus,
  type StockAdjustmentView,
  type StockOpeningCase,
} from '@bos/contracts';

import { NO_STOCK_ACCESS, quantityText, serialCount } from '@/components/supply/format';
import { STOCK_STATUS_LABELS } from '@/components/supply/stock-status-badge';

export {
  NO_STOCK_ACCESS,
  quantityText,
  serialCount,
  STOCK_ADJUSTMENT_REASON_LABEL,
  STOCK_ADJUSTMENT_SOURCE_LABEL,
};

export const ADJUSTMENTS_PATH = '/inventory/adjustments';

export const STOCK_ADJUSTMENT_STATUS_LABEL = STOCK_STATUS_LABELS.adjustment as Readonly<
  Record<StockAdjustmentStatus, string>
>;

export const STOCK_OPENING_CASE_LABEL: Readonly<Record<StockOpeningCase, string>> = {
  billed_expensed: 'Billed and already expensed',
  billed_before_books: 'Billed before the books started',
  unbilled: 'Not billed yet, in stock',
  unbilled_used: 'Not billed yet, already used',
};

export function adjustmentHeading(view: Pick<StockAdjustmentView, 'number'>): string {
  return view.number === null ? 'Draft adjustment' : `Adjustment ${view.number}`;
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
