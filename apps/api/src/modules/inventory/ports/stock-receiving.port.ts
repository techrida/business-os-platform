// The seam a goods receipt crosses into stock (P7). ReceiptsService calls it inside its own transaction; S26 binds
// the real adapter, until then the default adapter does nothing.
import type { Actor, DbTransaction, TxScope } from '../../../platform/db/tx';

export const STOCK_RECEIVING_PORT = Symbol('INVENTORY_STOCK_RECEIVING_PORT');

export interface StockReceiptLineInput {
  receiptLineId: string;
  itemId: string;
  locationId: string;
  quantity: string;
  valueNpr: string;
  /** S26: the same line in the PO's currency, 2 places: unit price x quantity. */
  amount: string;
  /** S26: the project of the PO line's purchase request, for the posting dims. */
  projectId: string | null;
  serialNos: string[];
  /** S26: the vendor warranty end of every serial unit of the line. */
  vendorWarrantyUntil: string | null;
  batches: { batchNo: string; quantity: string; expiryOn: string | null }[];
}
export interface StockReceiptInput {
  receiptId: string;
  receiptNumber: string;
  occurredOn: string;
  warehouseId: string;
  vendorId: string;
  currency: 'NPR' | 'INR' | 'USD';
  fxRate: string;
  /** S26: the PO's stored FX source and date; null for NPR. */
  fxSource: string | null;
  fxDate: string | null;
  lines: StockReceiptLineInput[];
}
export interface StockReceiptReversalInput {
  receiptId: string;
  receiptNumber: string;
  reversesReceiptId: string;
  occurredOn: string;
  /** S26: the PO's vendor (party of event 2). */
  vendorId: string;
  /** S26: true when the original receipt sent event 1 (a posted line with a value above zero). */
  forwardPosted: boolean;
  lines: { receiptLineId: string; reversesReceiptLineId: string }[];
}
export interface StockReceivingPort {
  postReceipt(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    input: StockReceiptInput,
  ): Promise<void>;
  postReceiptReversal(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    input: StockReceiptReversalInput,
  ): Promise<void>;
}
