// Purchase order terms and remaining value (unit S04): the terms text of the issue and amend bodies, and the
// remaining value on the purchase order detail.
import { z } from 'zod';

import { CurrencySchema, DecimalString } from '../money.js';

export const PO_TERMS_MAX = 10000;

/** Terms and conditions of a purchase order; empty means "no terms" and is stored as null. */
export const PoTermsTextSchema = z.string().trim().max(PO_TERMS_MAX);
export type PoTermsText = z.infer<typeof PoTermsTextSchema>;

/** In the order's currency: the sum of line totals, the value of what was received, the value still open. */
export const PoRemainingValueSchema = z.strictObject({
  currency: CurrencySchema,
  orderedTotal: DecimalString,
  receivedValue: DecimalString,
  remainingValue: DecimalString,
});
export type PoRemainingValue = z.infer<typeof PoRemainingValueSchema>;
