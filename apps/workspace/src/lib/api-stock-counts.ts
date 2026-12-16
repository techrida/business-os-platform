import 'server-only';

import {
  CreateStockCountBodySchema,
  ListStockCountsQuerySchema,
  StockCountListItemSchema,
  StockCountVersionBodySchema,
  PutStockCountLinesBodySchema,
  StockCountViewSchema,
  type CreateStockCountBody,
  type ListStockCountsQuery,
  type PutStockCountLinesBody,
  type StockCountListItem,
  type StockCountVersionBody,
  type StockCountView,
} from '@bos/contracts';

import { call, callList, jsonInit, listQuery, seg } from './api-procurement';
import type { Session } from './session';

const PATH = '/v1/inventory/counts';

export function listStockCounts(
  session: Session,
  query: Partial<ListStockCountsQuery>,
): Promise<{ items: StockCountListItem[]; total: number }> {
  const parsed = ListStockCountsQuerySchema.parse(query);
  return callList(session, listQuery(PATH, parsed), StockCountListItemSchema);
}

export function getStockCount(session: Session, id: string): Promise<StockCountView> {
  return call(session, PATH + '/' + seg(id), StockCountViewSchema);
}

export function createStockCount(
  session: Session,
  body: CreateStockCountBody,
  idempotencyKey: string,
): Promise<StockCountView> {
  return call(
    session,
    PATH,
    StockCountViewSchema,
    jsonInit('POST', CreateStockCountBodySchema.parse(body), idempotencyKey),
  );
}

export function startStockCount(
  session: Session,
  id: string,
  body: StockCountVersionBody,
  idempotencyKey: string,
): Promise<StockCountView> {
  return call(
    session,
    PATH + '/' + seg(id) + '/start',
    StockCountViewSchema,
    jsonInit('POST', StockCountVersionBodySchema.parse(body), idempotencyKey),
  );
}

export function putStockCountLines(
  session: Session,
  id: string,
  body: PutStockCountLinesBody,
  idempotencyKey: string,
): Promise<StockCountView> {
  return call(
    session,
    PATH + '/' + seg(id) + '/lines',
    StockCountViewSchema,
    jsonInit('PUT', PutStockCountLinesBodySchema.parse(body), idempotencyKey),
  );
}

export function submitStockCount(
  session: Session,
  id: string,
  body: StockCountVersionBody,
  idempotencyKey: string,
): Promise<StockCountView> {
  return call(
    session,
    PATH + '/' + seg(id) + '/submit',
    StockCountViewSchema,
    jsonInit('POST', StockCountVersionBodySchema.parse(body), idempotencyKey),
  );
}

export function reviewStockCount(
  session: Session,
  id: string,
  body: StockCountVersionBody,
  idempotencyKey: string,
): Promise<StockCountView> {
  return call(
    session,
    PATH + '/' + seg(id) + '/review',
    StockCountViewSchema,
    jsonInit('POST', StockCountVersionBodySchema.parse(body), idempotencyKey),
  );
}

export function cancelStockCount(
  session: Session,
  id: string,
  body: StockCountVersionBody,
  idempotencyKey: string,
): Promise<StockCountView> {
  return call(
    session,
    PATH + '/' + seg(id) + '/cancel',
    StockCountViewSchema,
    jsonInit('POST', StockCountVersionBodySchema.parse(body), idempotencyKey),
  );
}
