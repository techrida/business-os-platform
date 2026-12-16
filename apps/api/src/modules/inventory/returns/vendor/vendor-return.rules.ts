// Pure rules of returns to vendors (P7 unit S35): value out, billed/unbilled split and the allowed actions.
import type { StockReturnView } from '@bos/contracts';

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
  void input;
  throw new Error('not implemented');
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
  void input;
  throw new Error('not implemented');
}

export function vendorReturnCan(
  view: Pick<StockReturnView, 'status'>,
  grants: { manage: boolean; move: boolean },
): StockReturnView['can'] {
  void view;
  void grants;
  throw new Error('not implemented');
}
