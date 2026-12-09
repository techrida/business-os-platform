// Read-only stock availability (P7). S23 binds the real adapter; until then the default adapter returns no rows.
import type { DbTransaction, TxScope } from '../../../platform/db/tx';

export const STOCK_AVAILABILITY_PORT = Symbol('INVENTORY_STOCK_AVAILABILITY_PORT');

export interface ItemAvailability {
  itemId: string;
  onHand: string;
  reserved: string;
  available: string;
}
export interface StockAvailabilityPort {
  /** One row per item id asked for that has stock in the entity; an item with none is left out. Pass the caller’s transaction when already in one. */
  forItems(
    scope: TxScope,
    itemIds: readonly string[],
    warehouseId?: string,
    tx?: DbTransaction,
  ): Promise<ItemAvailability[]>;
}
