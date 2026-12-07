import 'server-only';

import {
  ItemAvailabilityViewSchema,
  StockMovementRowSchema,
  StockRowSchema,
  type ItemAvailabilityView,
  type StockMovementRow,
  type StockMovementSourceType,
  type StockMovementType,
  type StockRow,
} from '@bos/contracts';

import { call, callList, listQuery, seg } from './api-procurement';
import type { Session } from './session';

export interface StockListParams {
  q?: string;
  itemId?: string;
  warehouseId?: readonly string[];
  locationId?: readonly string[];
  categoryId?: readonly string[];
  onlyAvailable?: boolean;
  limit: number;
  offset: number;
}

export interface MovementListParams {
  itemId?: string;
  warehouseId?: readonly string[];
  locationId?: string;
  movementType?: readonly StockMovementType[];
  sourceType?: readonly StockMovementSourceType[];
  sourceId?: string;
  from?: string;
  to?: string;
  limit: number;
  offset: number;
}

/** One page of `GET /v1/inventory/stock` (needs `inventory.stock.read`) and the total from `X-Total-Count`. */
export function listStock(
  session: Session,
  params: StockListParams,
): Promise<{ items: StockRow[]; total: number }> {
  const { q, itemId, warehouseId, locationId, categoryId, onlyAvailable, limit, offset } = params;
  return callList(
    session,
    listQuery('/v1/inventory/stock', {
      q,
      itemId,
      warehouseId,
      locationId,
      categoryId,
      onlyAvailable: onlyAvailable === undefined ? undefined : String(onlyAvailable),
      limit,
      offset,
    }),
    StockRowSchema,
  );
}

/** One page of `GET /v1/inventory/movements`, newest posting first; `runningQuantity` only when `itemId` is given. */
export function listStockMovements(
  session: Session,
  params: MovementListParams,
): Promise<{ items: StockMovementRow[]; total: number }> {
  return callList(
    session,
    listQuery('/v1/inventory/movements', { ...params }),
    StockMovementRowSchema,
  );
}

/** `GET /v1/catalogue/items/:id/availability`: the item's stock per warehouse, storage locations only. */
export function getItemAvailability(
  session: Session,
  itemId: string,
): Promise<ItemAvailabilityView> {
  return call(
    session,
    `/v1/catalogue/items/${seg(itemId)}/availability`,
    ItemAvailabilityViewSchema,
  );
}
