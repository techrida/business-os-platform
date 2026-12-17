import 'server-only';

import {
  StockTransferListItemSchema,
  StockTransferViewSchema,
  type CreateStockTransferBody,
  type DispatchStockTransferBody,
  type ReceiveStockTransferBody,
  type StockTransferListItem,
  type StockTransferStatus,
  type StockTransferVersionBody,
  type StockTransferView,
  type UpdateStockTransferBody,
} from '@bos/contracts';

import { call, callList, jsonInit, listQuery, seg } from './api-procurement';
import type { Session } from './session';

const PATH = '/v1/inventory/transfers';

export interface TransferListParams {
  q?: string;
  status?: readonly StockTransferStatus[];
  warehouseId?: readonly string[];
  limit: number;
  offset: number;
}

export function listStockTransfers(
  session: Session,
  params: TransferListParams,
): Promise<{ items: StockTransferListItem[]; total: number }> {
  return callList(
    session,
    listQuery(PATH, {
      q: params.q,
      status: params.status,
      warehouseId: params.warehouseId,
      limit: params.limit,
      offset: params.offset,
    }),
    StockTransferListItemSchema,
  );
}

export function getStockTransfer(session: Session, id: string): Promise<StockTransferView> {
  return call(session, `${PATH}/${seg(id)}`, StockTransferViewSchema);
}

export function createStockTransfer(
  session: Session,
  body: CreateStockTransferBody,
  idempotencyKey: string,
): Promise<StockTransferView> {
  return call(session, PATH, StockTransferViewSchema, jsonInit('POST', body, idempotencyKey));
}

export function updateStockTransfer(
  session: Session,
  id: string,
  body: UpdateStockTransferBody,
  idempotencyKey: string,
): Promise<StockTransferView> {
  return call(
    session,
    `${PATH}/${seg(id)}`,
    StockTransferViewSchema,
    jsonInit('PATCH', body, idempotencyKey),
  );
}

export function dispatchStockTransfer(
  session: Session,
  id: string,
  body: DispatchStockTransferBody,
  idempotencyKey: string,
): Promise<StockTransferView> {
  return call(
    session,
    `${PATH}/${seg(id)}/dispatch`,
    StockTransferViewSchema,
    jsonInit('POST', body, idempotencyKey),
  );
}

export function receiveStockTransfer(
  session: Session,
  id: string,
  body: ReceiveStockTransferBody,
  idempotencyKey: string,
): Promise<StockTransferView> {
  return call(
    session,
    `${PATH}/${seg(id)}/receive`,
    StockTransferViewSchema,
    jsonInit('POST', body, idempotencyKey),
  );
}

export function cancelStockTransfer(
  session: Session,
  id: string,
  body: StockTransferVersionBody,
  idempotencyKey: string,
): Promise<StockTransferView> {
  return call(
    session,
    `${PATH}/${seg(id)}/cancel`,
    StockTransferViewSchema,
    jsonInit('POST', body, idempotencyKey),
  );
}
