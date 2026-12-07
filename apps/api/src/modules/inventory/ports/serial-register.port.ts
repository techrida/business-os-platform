// The seam StockLedgerService uses for serial-tracked units (P7). S24 binds the real register; until then the
// default adapter refuses every call with 409 serial_not_available.
import type { StockSerialStatus } from '@bos/contracts';

import type { Actor, DbTransaction, TxScope } from '../../../platform/db/tx';

export const SERIAL_REGISTER_PORT = Symbol('INVENTORY_SERIAL_REGISTER_PORT');

export interface SerialDocumentRef {
  documentType:
    | 'receipt'
    | 'delivery_order'
    | 'stock_issue'
    | 'stock_transfer'
    | 'stock_return'
    | 'stock_adjustment';
  documentId: string;
}
export interface SerialPlace {
  warehouseId: string;
  locationId: string;
  batchId: string | null;
}
export interface SerialEnterInput {
  itemId: string;
  place: SerialPlace;
  toStatus: 'in_stock' | 'quarantine';
  units: { serialNo: string; costNpr: string }[];
  receiptLineId: string | null;
  vendorId: string | null;
  vendorWarrantyUntil: string | null;
  movementId: string;
  document: SerialDocumentRef;
}
export interface SerialChangeInput {
  itemId: string;
  serialIds: string[];
  toStatus: StockSerialStatus;
  place: SerialPlace | null;
  movementId: string | null;
  document: SerialDocumentRef;
  delivery?: {
    customerPartyId: string;
    salesOrderId: string;
    projectId: string | null;
    deliveryOrderLineId: string;
    customerWarrantyUntil: string | null;
  };
}
export interface SerialUnit {
  serialId: string;
  serialNo: string;
  costNpr: string;
}
export interface SerialLockInput {
  itemId: string;
  serialIds: string[];
  at: SerialPlace | null;
  /** Operation-specific starting states, in addition to the general transition map. */
  allowedStatuses?: readonly StockSerialStatus[];
}
export interface SerialRegisterPort {
  enter(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    input: SerialEnterInput,
  ): Promise<SerialUnit[]>;
  change(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    input: SerialChangeInput,
  ): Promise<SerialUnit[]>;
  /** Locks the units (ascending id, FOR UPDATE) and returns them; every id must be a unit of `itemId` in this entity and, when `at` is given, sit at that location and batch (else 409 `serial_not_available`). An empty serial list locks the item for a fresh receipt. Called by StockLedgerService before it posts, so the lock order stays balance, serial, cost. */
  lockUnits(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    input: SerialLockInput,
  ): Promise<SerialUnit[]>;
  adjustCost(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    input: { serialId: string; deltaNpr: string }[],
  ): Promise<void>;
}
