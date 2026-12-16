import 'server-only';

import {
  CancelStockReturnBodySchema,
  CreateCustomerReturnBodySchema,
  DisposeStockReturnLineBodySchema,
  LinkStockReturnCreditBodySchema,
  ListStockReturnsQuerySchema,
  ReceiveCustomerReturnBodySchema,
  StockReturnListItemSchema,
  StockReturnVersionBodySchema,
  StockReturnViewSchema,
  type CancelStockReturnBody,
  type CreateCustomerReturnBody,
  type DisposeStockReturnLineBody,
  type LinkStockReturnCreditBody,
  type ReceiveCustomerReturnBody,
  type StockReturnKind,
  type StockReturnListItem,
  type StockReturnStatus,
  type StockReturnVersionBody,
  type StockReturnView,
} from '@bos/contracts';

import { call, callList, jsonInit, listQuery, seg } from './api-procurement';
import type { Session } from './session';

// The workspace BFF to the stock return routes (`/v1/inventory/returns`, unit S34). Server-only: every call
// carries the user's access token. Every write takes its Idempotency-Key as a required argument.

const PATH = '/v1/inventory/returns';

export interface ReturnListParams {
  q?: string;
  kind?: readonly StockReturnKind[];
  status?: readonly StockReturnStatus[];
  deliveryOrderId?: string;
  limit: number;
  offset: number;
}

export function listStockReturns(
  session: Session,
  params: ReturnListParams,
): Promise<{ items: StockReturnListItem[]; total: number }> {
  const parsed = ListStockReturnsQuerySchema.parse({
    q: params.q,
    kind: params.kind,
    status: params.status,
    deliveryOrderId: params.deliveryOrderId,
    limit: params.limit,
    offset: params.offset,
  });
  return callList(
    session,
    listQuery(PATH, {
      q: parsed.q,
      kind: parsed.kind,
      status: parsed.status,
      deliveryOrderId: parsed.deliveryOrderId,
      limit: parsed.limit,
      offset: parsed.offset,
    }),
    StockReturnListItemSchema,
  );
}

export function getStockReturn(session: Session, id: string): Promise<StockReturnView> {
  return call(session, PATH + '/' + seg(id), StockReturnViewSchema);
}

export function createCustomerReturn(
  session: Session,
  body: CreateCustomerReturnBody,
  idempotencyKey: string,
): Promise<StockReturnView> {
  return call(
    session,
    PATH + '/customer',
    StockReturnViewSchema,
    jsonInit('POST', CreateCustomerReturnBodySchema.parse(body), idempotencyKey),
  );
}

export function authoriseStockReturn(
  session: Session,
  id: string,
  body: StockReturnVersionBody,
  idempotencyKey: string,
): Promise<StockReturnView> {
  return call(
    session,
    PATH + '/' + seg(id) + '/authorise',
    StockReturnViewSchema,
    jsonInit('POST', StockReturnVersionBodySchema.parse(body), idempotencyKey),
  );
}

export function cancelStockReturn(
  session: Session,
  id: string,
  body: CancelStockReturnBody,
  idempotencyKey: string,
): Promise<StockReturnView> {
  return call(
    session,
    PATH + '/' + seg(id) + '/cancel',
    StockReturnViewSchema,
    jsonInit('POST', CancelStockReturnBodySchema.parse(body), idempotencyKey),
  );
}

export function receiveCustomerReturn(
  session: Session,
  id: string,
  body: ReceiveCustomerReturnBody,
  idempotencyKey: string,
): Promise<StockReturnView> {
  return call(
    session,
    PATH + '/' + seg(id) + '/receive',
    StockReturnViewSchema,
    jsonInit('POST', ReceiveCustomerReturnBodySchema.parse(body), idempotencyKey),
  );
}

export function disposeStockReturnLine(
  session: Session,
  id: string,
  lineId: string,
  body: DisposeStockReturnLineBody,
  idempotencyKey: string,
): Promise<StockReturnView> {
  return call(
    session,
    PATH + '/' + seg(id) + '/lines/' + seg(lineId) + '/disposition',
    StockReturnViewSchema,
    jsonInit('POST', DisposeStockReturnLineBodySchema.parse(body), idempotencyKey),
  );
}

export function linkStockReturnCredit(
  session: Session,
  id: string,
  body: LinkStockReturnCreditBody,
  idempotencyKey: string,
): Promise<StockReturnView> {
  return call(
    session,
    PATH + '/' + seg(id) + '/credit',
    StockReturnViewSchema,
    jsonInit('POST', LinkStockReturnCreditBodySchema.parse(body), idempotencyKey),
  );
}
