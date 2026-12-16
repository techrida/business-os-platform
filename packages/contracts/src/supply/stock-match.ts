// The stock split of a vendor bill line (P7 unit S27; names/supply/api.md 3.21).
import { z } from 'zod';

import { DecimalString } from '../money.js';
import { NonNegativeDecimalString } from '../quotations.js';

/** Set at approval on a stock line. The two variances are signed and sum to the line cost minus the cleared value. */
export const StockMatchSplitSchema = z.object({
  grniClearedNpr: NonNegativeDecimalString,
  varianceToStockNpr: DecimalString,
  varianceToPpvNpr: DecimalString,
});
export type StockMatchSplit = z.infer<typeof StockMatchSplitSchema>;

/** The two fields every bill line read gains. `stockMatch` is null until the bill is approved. */
export const BillLineStockMatchSchema = z.object({
  stockMatched: z.boolean(),
  stockMatch: StockMatchSplitSchema.nullable(),
});
export type BillLineStockMatch = z.infer<typeof BillLineStockMatchSchema>;

/** Bill statuses whose lines are in the books (cleared receipt value counts only for these). */
export const POSTED_BILL_STATUSES = ['approved', 'partially_paid', 'paid'] as const;
