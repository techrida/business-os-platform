// Inputs and results of StockLedgerService (P7 unit S22; names/supply/api.md 4.5).
import type { StockMovementSourceType, StockMovementType } from '@bos/contracts';

import type { SerialChangeInput, SerialUnit } from '../ports/serial-register.port';

export interface StockDocumentRef {
  sourceType: StockMovementSourceType;
  sourceId: string;
  occurredOn: string;
}
export interface StockPlace {
  warehouseId: string;
  locationId: string;
  batchId: string | null;
}
export interface StockBatchInput {
  batchNo: string;
  expiryOn: string | null;
  manufacturedOn: string | null;
  vendorId: string | null;
}

export interface StockInLine {
  sourceLineId: string;
  movementType: 'receipt' | 'customer_return' | 'issue_reversal' | 'adjustment_in';
  itemId: string;
  place: StockPlace;
  quantity: string;
  valueNpr: string;
  newSerials?: { serialNo: string; costNpr: string }[];
  returningSerialIds?: string[];
  receiptLineId?: string;
  vendorId?: string;
  /** (S22) Passed to SerialRegisterPort.enter; the vendor warranty end of new serial units. */
  vendorWarrantyUntil?: string;
  reversesMovementId?: string;
}
export interface StockOutLine {
  sourceLineId: string;
  movementType: 'receipt_reversal' | 'delivery' | 'vendor_return' | 'issue' | 'adjustment_out';
  itemId: string;
  place: StockPlace;
  quantity: string;
  serialIds?: string[];
  exactValueNpr?: string;
  fromReservation?: boolean;
  delivery?: SerialChangeInput['delivery'];
  reversesMovementId?: string;
}
export interface StockMoveLine {
  sourceLineId: string;
  itemId: string;
  from: StockPlace;
  to: StockPlace;
  quantity: string;
  serialIds?: string[];
}
export interface StockRevalueLine {
  sourceLineId: string;
  itemId: string;
  deltaNpr: string;
  serialDeltas?: { serialId: string; deltaNpr: string }[];
  reversesMovementId?: string;
}
export interface StockReserveLine {
  sourceLineId: string;
  itemId: string;
  place: StockPlace;
  quantity: string;
  serialIds?: string[];
}
/** (S22) One line to release: the reserved serial units go back to in_stock. */
export interface StockReleaseLine {
  sourceLineId: string;
  serialIds?: string[];
}
export interface PostedMovement {
  movementId: string;
  sourceLineId: string;
  movementType: StockMovementType;
  itemId: string;
  categoryId: string;
  quantity: string;
  valueNpr: string;
  serials: SerialUnit[];
}
export interface StockCoverage {
  itemId: string;
  onHand: string;
  poolValueNpr: string;
}
