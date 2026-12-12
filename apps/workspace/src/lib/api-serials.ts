import 'server-only';

import {
  StockBatchListItemSchema,
  StockSerialListItemSchema,
  StockSerialViewSchema,
  type StockBatchListItem,
  type StockSerialListItem,
  type StockSerialStatus,
  type StockSerialView,
} from '@bos/contracts';

import { call, callList, listQuery, seg } from './api-procurement';
import type { Session } from './session';

const SERIALS_PATH = '/v1/inventory/serials';
const BATCHES_PATH = '/v1/inventory/batches';

export interface SerialListParams {
  q?: string | undefined;
  itemId?: string | undefined;
  status?: readonly StockSerialStatus[] | undefined;
  warehouseId?: readonly string[] | undefined;
  locationId?: string | undefined;
  customerPartyId?: string | undefined;
  salesOrderId?: string | undefined;
  projectId?: string | undefined;
  warrantyEndsBy?: string | undefined;
  limit: number;
  offset: number;
}

export interface BatchListParams {
  q?: string | undefined;
  itemId?: string | undefined;
  expiringBefore?: string | undefined;
  limit: number;
  offset: number;
}

/** `GET /v1/inventory/serials` (needs `inventory.stock.read`): one page of serial units and the match count. */
export function listStockSerials(
  session: Session,
  params: SerialListParams,
): Promise<{ items: StockSerialListItem[]; total: number }> {
  return callList(
    session,
    listQuery(SERIALS_PATH, {
      q: params.q,
      itemId: params.itemId,
      status: params.status,
      warehouseId: params.warehouseId,
      locationId: params.locationId,
      customerPartyId: params.customerPartyId,
      salesOrderId: params.salesOrderId,
      projectId: params.projectId,
      warrantyEndsBy: params.warrantyEndsBy,
      limit: params.limit,
      offset: params.offset,
    }),
    StockSerialListItemSchema,
  );
}

/** `GET /v1/inventory/serials/:id`: one unit with its history; 404 outside the acting entity. */
export function getStockSerial(session: Session, id: string): Promise<StockSerialView> {
  return call(session, `${SERIALS_PATH}/${seg(id)}`, StockSerialViewSchema);
}

/** `GET /v1/inventory/batches` (needs `inventory.stock.read`): one page of batches with the quantity in stock. */
export function listStockBatches(
  session: Session,
  params: BatchListParams,
): Promise<{ items: StockBatchListItem[]; total: number }> {
  return callList(
    session,
    listQuery(BATCHES_PATH, {
      q: params.q,
      itemId: params.itemId,
      expiringBefore: params.expiringBefore,
      limit: params.limit,
      offset: params.offset,
    }),
    StockBatchListItemSchema,
  );
}
