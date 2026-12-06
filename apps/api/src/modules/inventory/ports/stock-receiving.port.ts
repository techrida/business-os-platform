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
  serialNos: string[];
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
  lines: StockReceiptLineInput[];
}
export interface StockReceiptReversalInput {
  receiptId: string;
  receiptNumber: string;
  reversesReceiptId: string;
  occurredOn: string;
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
