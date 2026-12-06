// Line comparison of an RFQ (unit S05): every figure is computed by the API. Internal only, never a portal view.
import { z } from 'zod';

import { CurrencySchema, DecimalString } from '../money.js';
import { NonNegativeDecimalString, QuantityString } from '../quotations.js';

export const RfqComparisonCellSchema = z.strictObject({
  quotationId: z.guid(),
  quoted: z.boolean(),
  /** The quantity the vendor quoted; a cell whose quantity is not the request's has no Lowest mark and no percents. */
  quantity: QuantityString.nullable(),
  /** In the quotation's currency. */
  unitPrice: NonNegativeDecimalString.nullable(),
  /** The line before tax, in NPR at the quotation's rate. */
  lineTotalNpr: NonNegativeDecimalString.nullable(),
  diffFromEstimateNpr: DecimalString.nullable(),
  /** Two decimal places; null when the estimate is zero or the line was not quoted. */
  diffFromEstimatePct: z.string().nullable(),
  diffFromLowestNpr: DecimalString.nullable(),
  diffFromLowestPct: z.string().nullable(),
  isLowest: z.boolean(),
});
export type RfqComparisonCell = z.infer<typeof RfqComparisonCellSchema>;

export const RfqComparisonLineSchema = z.strictObject({
  purchaseRequestLineId: z.guid(),
  lineNo: z.number().int(),
  description: z.string(),
  uom: z.string(),
  quantity: QuantityString,
  /** In the purchase request's currency. */
  estimatedUnitPrice: NonNegativeDecimalString,
  estimatedAmountNpr: NonNegativeDecimalString,
  /** One per vendor, in the order of `vendors`. */
  cells: z.array(RfqComparisonCellSchema),
});
export type RfqComparisonLine = z.infer<typeof RfqComparisonLineSchema>;

export const RfqComparisonVendorSchema = z.strictObject({
  quotationId: z.guid(),
  vendorId: z.guid(),
  vendorName: z.string(),
  revisionNo: z.number().int(),
  currency: CurrencySchema,
  fxRate: z.string(),
  subtotalNpr: NonNegativeDecimalString,
  taxNpr: NonNegativeDecimalString,
  totalNpr: NonNegativeDecimalString,
  deliveryDays: z.number().int().nullable(),
  warranty: z.string().nullable(),
  terms: z.string().nullable(),
  /** The mean score (two places), null when nobody scored; left out for a reader without procurement.sourcing. */
  score: z.string().nullable().optional(),
  isRecommended: z.boolean(),
});
export type RfqComparisonVendor = z.infer<typeof RfqComparisonVendorSchema>;

export const RfqComparisonViewSchema = z.strictObject({
  rfqId: z.guid(),
  rfqNumber: z.string(),
  /** Cheapest total in NPR first. */
  vendors: z.array(RfqComparisonVendorSchema),
  /** In request line order. */
  lines: z.array(RfqComparisonLineSchema),
});
export type RfqComparisonView = z.infer<typeof RfqComparisonViewSchema>;
