// Supply contracts of this area (P7). Filled by the Supply unit that owns it.
import { z } from 'zod';

export const STOCK_COUNT_STATUSES = [
  'draft',
  'counting',
  'submitted',
  'adjusting',
  'closed',
  'cancelled',
] as const;
export const StockCountStatusSchema = z.enum(STOCK_COUNT_STATUSES);
export type StockCountStatus = z.infer<typeof StockCountStatusSchema>;

export const STOCK_COUNT_SCOPE_KINDS = ['all', 'locations', 'categories'] as const;

export const STOCK_COUNT_STATUS_LABEL: Readonly<Record<StockCountStatus, string>> = {
  draft: 'Draft',
  counting: 'Counting',
  submitted: 'Submitted',
  adjusting: 'Adjustment waiting',
  closed: 'Closed',
  cancelled: 'Cancelled',
};

export function canTransitionStockCount(
  _from: StockCountStatus,
  _to: StockCountStatus,
): boolean {
  throw new Error('not implemented');
}

export const StockCountScopeSchema = z.never();
export const CreateStockCountBodySchema = z.never();
