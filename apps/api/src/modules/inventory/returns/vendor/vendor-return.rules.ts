// Pure rules of returns to vendors (P7 unit S35): value out, billed/unbilled split and the allowed actions.
import type { StockReturnView } from '@bos/contracts';
import { Dec, roundMoney } from '@bos/money-rules';

export const VENDOR_RETURN_SERIES = 'RTV';

export interface VendorLineValueInput {
  tracking: 'none' | 'serial' | 'batch';
  quantity: string;
  /** receipt_lines.quantity and receipt_lines.stock_value_npr of the receipt line. */
  receiptQuantity: string;
  receiptValueNpr: string;
  /** The item's pool now (StockLedgerService.coverage), lowered by earlier lines of the same item in this return. */
  poolQuantity: string;
  poolValueNpr: string;
}
/** Value out for one non-serial line, 2 places; null for a serial line (the ledger sums the units' cost). */
export function vendorLineValue(input: VendorLineValueInput): string | null {
  if (input.tracking === 'serial') return null;
  const quantity = new Dec(input.quantity);
  if (quantity.equals(new Dec(input.poolQuantity))) {
    return new Dec(input.poolValueNpr).toFixed(2);
  }
  const receiptQuantity = new Dec(input.receiptQuantity);
  const pro = roundMoney(
    new Dec(input.receiptValueNpr).times(quantity).div(receiptQuantity),
  );
  return Dec.min(pro, new Dec(input.poolValueNpr)).toFixed(2);
}

export interface SplitInput {
  /** The line's value out (positive, 2 places) and quantity. */
  valueNpr: string;
  quantity: string;
  /** Quantity of the PO line still unbilled before this line (never below 0). */
  openUnbilledQuantity: string;
}
/** Unbilled first: unbilled = value × min(quantity, open) / quantity; billed = value − unbilled. */
export function splitBilled(input: SplitInput): {
  unbilledNpr: string;
  billedNpr: string;
  unbilledQuantity: string;
} {
  const quantity = new Dec(input.quantity);
  const u = Dec.min(quantity, Dec.max(new Dec(0), new Dec(input.openUnbilledQuantity)));
  const value = new Dec(input.valueNpr);
  const unbilled = u.isZero()
    ? new Dec(0)
    : u.equals(quantity)
      ? value
      : roundMoney(value.times(u).div(quantity));
  const billed = value.minus(unbilled);
  return {
    unbilledNpr: unbilled.toFixed(2),
    billedNpr: billed.toFixed(2),
    unbilledQuantity: u.toFixed(4),
  };
}

export function vendorReturnCan(
  view: Pick<StockReturnView, 'status'>,
  grants: { manage: boolean; move: boolean },
): StockReturnView['can'] {
  return {
    authorise: false,
    cancel: grants.manage && view.status === 'draft',
    receive: false,
    dispose: false,
    linkCredit: false,
    dispatch: grants.move && view.status === 'draft',
    settle: grants.manage && view.status === 'dispatched',
  };
}
