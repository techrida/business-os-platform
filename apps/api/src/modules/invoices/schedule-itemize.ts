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
  { kind: 'itemized'; lines: ItemizedInvoiceLine[] } | { kind: 'lump'; reason: ItemizeLumpReason };

export function itemizeScheduleInvoice(input: ItemizeInput): ItemizeResult {
  if (input.orderLines.length === 0) return { kind: 'lump', reason: 'no_order_lines' };

  for (const line of input.orderLines) {
    if (input.orderBaseByTaxCode[line.taxCodeId] === undefined) {
      return { kind: 'lump', reason: 'base_mismatch' };
    }
  }

  for (const [code, base] of Object.entries(input.orderBaseByTaxCode)) {
    const lineBase = input.orderLines
      .filter((line) => line.taxCodeId === code)
      .reduce((sum, line) => sum.plus(line.taxable), new Dec(0));
    if (!lineBase.eq(new Dec(base))) return { kind: 'lump', reason: 'base_mismatch' };
  }

  const lineIds = new Set(input.orderLines.map((line) => line.id));
  for (const [id, taxable] of Object.entries(input.alreadyInvoicedByOrderLine)) {
    if (!new Dec(taxable).isZero() && !lineIds.has(id)) {
      return { kind: 'lump', reason: 'unknown_order_line' };
    }
  }

  const remainingByLineId = new Map<string, Dec>();
  for (const line of input.orderLines) {
    const remaining = new Dec(line.taxable).minus(
      new Dec(input.alreadyInvoicedByOrderLine[line.id] ?? '0'),
    );
    if (remaining.isNegative()) return { kind: 'lump', reason: 'negative_remaining' };
    remainingByLineId.set(line.id, remaining);
  }

  const out: { lineNo: number; line: Omit<ItemizedInvoiceLine, 'lineNo'> }[] = [];
  for (const [code, sliceText] of Object.entries(input.sliceTaxableByTaxCode)) {
    const total = new Dec(sliceText);
    if (total.isZero()) continue;

    const group = input.orderLines
      .filter((line) => line.taxCodeId === code)
      .toSorted((left, right) => left.lineNo - right.lineNo);
    if (group.length === 0) return { kind: 'lump', reason: 'no_order_lines' };

    const remaining = group.map((line) => remainingByLineId.get(line.id) ?? new Dec(0));
    const remainingTotal = remaining.reduce((sum, value) => sum.plus(value), new Dec(0));
    if (total.gt(remainingTotal)) return { kind: 'lump', reason: 'over_remaining' };

    const shares = allocateLargestRemainder(total, remaining);
    for (const [index, line] of group.entries()) {
      const share = shares[index];
      if (share === undefined || !share.gt(0)) continue;

      const quantity = new Dec(line.quantity);
      const unitPrice = new Dec(line.unitPrice);
      const taxable = new Dec(line.taxable);
      let itemQuantity = quantity.times(share).div(taxable).toDecimalPlaces(4, Dec.ROUND_HALF_UP);
      let gross = roundMoney(itemQuantity.times(unitPrice));
      if (gross.lt(share)) {
        itemQuantity = share.div(unitPrice).toDecimalPlaces(4, Dec.ROUND_CEIL);
        gross = roundMoney(itemQuantity.times(unitPrice));
      }
      const discountAlloc = gross.minus(share);

      out.push({
        lineNo: line.lineNo,
        line: {
          salesOrderLineId: line.id,
          catalogItemId: line.catalogItemId,
          description: line.description,
          supplyKind: line.supplyKind,
          hsCode: line.hsCode,
          hsDescription: line.hsDescription,
          uom: line.uom,
          quantity: itemQuantity.toFixed(4),
          unitPrice: unitPrice.toFixed(2),
          taxCodeId: line.taxCodeId,
          gross: gross.toFixed(2),
          discountAlloc: discountAlloc.toFixed(2),
          taxable: share.toFixed(2),
        },
      });
    }
  }

  return {
    kind: 'itemized',
    lines: out
      .toSorted((left, right) => left.lineNo - right.lineNo)
      .map(({ line }, index) => ({ lineNo: index + 1, ...line })),
  };
}
