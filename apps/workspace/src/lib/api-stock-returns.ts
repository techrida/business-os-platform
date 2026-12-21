import 'server-only';

import {
  CancelStockReturnBodySchema,
  CreateCustomerReturnBodySchema,
  CreateVendorReturnBodySchema,
  DispatchVendorReturnBodySchema,
  DisposeStockReturnLineBodySchema,
  LinkStockReturnCreditBodySchema,
  ListStockReturnsQuerySchema,
  ReceiveCustomerReturnBodySchema,
  SettleVendorReturnBodySchema,
  StockReturnListItemSchema,
  StockReturnVersionBodySchema,
  StockReturnViewSchema,
  VendorReturnSourceSchema,
  type CancelStockReturnBody,
  type CreateCustomerReturnBody,
  type CreateVendorReturnBody,
  type DispatchVendorReturnBody,
  type DisposeStockReturnLineBody,
  type LinkStockReturnCreditBody,
  type ReceiveCustomerReturnBody,
  type SettleVendorReturnBody,
  type StockReturnKind,
  type StockReturnListItem,
  type StockReturnStatus,
  type StockReturnVersionBody,
  type StockReturnView,
  type VendorReturnSource,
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

export function getVendorReturnSource(
  session: Session,
  query: { receiptId: string } | { returnLineId: string },
): Promise<VendorReturnSource> {
  return call(session, listQuery(PATH + '/vendor/source', query), VendorReturnSourceSchema);
}

export function createVendorReturn(
  session: Session,
  body: CreateVendorReturnBody,
  idempotencyKey: string,
): Promise<StockReturnView> {
  return call(
    session,
    PATH + '/vendor',
    StockReturnViewSchema,
    jsonInit('POST', CreateVendorReturnBodySchema.parse(body), idempotencyKey),
  );
}

export function dispatchVendorReturn(
  session: Session,
  id: string,
  body: DispatchVendorReturnBody,
  idempotencyKey: string,
): Promise<StockReturnView> {
  return call(
    session,
    PATH + '/' + seg(id) + '/dispatch',
    StockReturnViewSchema,
    jsonInit('POST', DispatchVendorReturnBodySchema.parse(body), idempotencyKey),
  );
}

export function settleVendorReturn(
  session: Session,
  id: string,
  body: SettleVendorReturnBody,
  idempotencyKey: string,
): Promise<StockReturnView> {
  return call(
    session,
    PATH + '/' + seg(id) + '/settle',
    StockReturnViewSchema,
    jsonInit('POST', SettleVendorReturnBodySchema.parse(body), idempotencyKey),
  );
}
