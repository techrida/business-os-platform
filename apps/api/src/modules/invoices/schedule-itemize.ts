// Itemized schedule invoices (P7 C32, decision P13 "itemize later"). Pure: no I/O. Takes the taxable of each tax
// bucket that priceSlice cut for one schedule line and spreads it over the sales order lines of that tax code, in
// proportion to what each line still has to be invoiced. The tax buckets, the VAT and the totals stay priceSlice's.
import { Dec, allocateLargestRemainder, roundMoney } from '@bos/money-rules';

import type { PricedInvoiceLine } from './invoice-pricing';

export interface ItemizeOrderLine {
  id: string;
  lineNo: number;
  catalogItemId: string | null;
  description: string;
  supplyKind: 'goods' | 'service' | null;
  hsCode: string | null;
  hsDescription: string | null;
  uom: string;
  /** numeric(18,4) text. */
  quantity: string;
  /** numeric(18,2) text. */
  unitPrice: string;
  taxCodeId: string;
  /** The order line's taxable (after its discount), numeric(18,2) text. */
  taxable: string;
}

export interface ItemizeInput {
  orderLines: readonly ItemizeOrderLine[];
  /** sales_order_tax_summary.base per tax_code_id. */
  orderBaseByTaxCode: Readonly<Record<string, string>>;
  /** The taxable of each bucket this invoice bills, per tax_code_id (priceSlice's lines). */
  sliceTaxableByTaxCode: Readonly<Record<string, string>>;
  /** Sum of invoice_lines.taxable already cut from each order line by live tax invoices, per sales_order_line_id. */
  alreadyInvoicedByOrderLine: Readonly<Record<string, string>>;
}

export interface ItemizedInvoiceLine extends PricedInvoiceLine {
  salesOrderLineId: string;
  supplyKind: 'goods' | 'service' | null;
  hsCode: string | null;
  hsDescription: string | null;
}

export const ITEMIZE_LUMP_REASONS = [
  'no_order_lines',
  'base_mismatch',
  'unknown_order_line',
  'negative_remaining',
  'over_remaining',
] as const;
export type ItemizeLumpReason = (typeof ITEMIZE_LUMP_REASONS)[number];

export type ItemizeResult =
  | { kind: 'itemized'; lines: ItemizedInvoiceLine[] }
  | { kind: 'lump'; reason: ItemizeLumpReason };

export function itemizeScheduleInvoice(_input: ItemizeInput): ItemizeResult {
  throw new Error('not implemented');
}
