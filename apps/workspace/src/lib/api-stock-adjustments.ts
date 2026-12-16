import 'server-only';

import {
  CreateStockAdjustmentBodySchema,
  LegacySerialViewSchema,
  LinkStockAdjustmentFileBodySchema,
  ListLegacySerialsQuerySchema,
  ListStockAdjustmentsQuerySchema,
  StockAdjustmentListItemSchema,
  StockAdjustmentVersionBodySchema,
  StockAdjustmentViewSchema,
  UpdateStockAdjustmentBodySchema,
  type CreateStockAdjustmentBody,
  type LegacySerialView,
  type LinkStockAdjustmentFileBody,
  type ListLegacySerialsQuery,
  type ListStockAdjustmentsQuery,
  type StockAdjustmentListItem,
  type StockAdjustmentVersionBody,
  type StockAdjustmentView,
  type UpdateStockAdjustmentBody,
} from '@bos/contracts';
import { z } from 'zod';

import { call, callList, jsonInit, listQuery, seg } from './api-procurement';
import type { Session } from './session';

// The workspace BFF to the stock adjustment routes (`/v1/inventory/adjustments`, unit S32). Server-only: every call
// carries the user's access token. Every write takes its Idempotency-Key as a required argument, so a missing key is a
// compile error. Money and quantities are the server's strings; nothing here adds or multiplies.

const PATH = '/v1/inventory/adjustments';

/** A DELETE answers 204 with no body, which `readBody` reads as `undefined`. */
const NOTHING = z.union([z.undefined(), z.null(), z.literal('')]);

export function listStockAdjustments(
  session: Session,
  query: Partial<ListStockAdjustmentsQuery>,
): Promise<{ items: StockAdjustmentListItem[]; total: number }> {
  const parsed = ListStockAdjustmentsQuerySchema.parse(query);
  return callList(session, listQuery(PATH, parsed), StockAdjustmentListItemSchema);
}

export function getStockAdjustment(session: Session, id: string): Promise<StockAdjustmentView> {
  return call(session, PATH + '/' + seg(id), StockAdjustmentViewSchema);
}

export function createStockAdjustment(
  session: Session,
  body: CreateStockAdjustmentBody,
  idempotencyKey: string,
): Promise<StockAdjustmentView> {
  return call(
    session,
    PATH,
    StockAdjustmentViewSchema,
    jsonInit('POST', CreateStockAdjustmentBodySchema.parse(body), idempotencyKey),
  );
}

export function updateStockAdjustment(
  session: Session,
  id: string,
  body: UpdateStockAdjustmentBody,
  idempotencyKey: string,
): Promise<StockAdjustmentView> {
  return call(
    session,
    PATH + '/' + seg(id),
    StockAdjustmentViewSchema,
    jsonInit('PATCH', UpdateStockAdjustmentBodySchema.parse(body), idempotencyKey),
  );
}

export function linkStockAdjustmentFile(
  session: Session,
  id: string,
  body: LinkStockAdjustmentFileBody,
  idempotencyKey: string,
): Promise<StockAdjustmentView> {
  return call(
    session,
    PATH + '/' + seg(id) + '/files',
    StockAdjustmentViewSchema,
    jsonInit('POST', LinkStockAdjustmentFileBodySchema.parse(body), idempotencyKey),
  );
}

export function removeStockAdjustmentFile(
  session: Session,
  id: string,
  documentId: string,
  idempotencyKey: string,
): Promise<void> {
  return call(session, PATH + '/' + seg(id) + '/files/' + seg(documentId), NOTHING, {
    method: 'DELETE',
    headers: { 'idempotency-key': idempotencyKey },
  }).then(() => undefined);
}

export function submitStockAdjustment(
  session: Session,
  id: string,
  body: StockAdjustmentVersionBody,
  idempotencyKey: string,
): Promise<StockAdjustmentView> {
  return call(
    session,
    PATH + '/' + seg(id) + '/submit',
    StockAdjustmentViewSchema,
    jsonInit('POST', StockAdjustmentVersionBodySchema.parse(body), idempotencyKey),
  );
}

export function discardStockAdjustment(
  session: Session,
  id: string,
  body: StockAdjustmentVersionBody,
  idempotencyKey: string,
): Promise<StockAdjustmentView> {
  return call(
    session,
    PATH + '/' + seg(id) + '/discard',
    StockAdjustmentViewSchema,
    jsonInit('POST', StockAdjustmentVersionBodySchema.parse(body), idempotencyKey),
  );
}

export function listLegacySerials(
  session: Session,
  query: Partial<ListLegacySerialsQuery>,
): Promise<{ items: LegacySerialView[]; total: number }> {
  const parsed = ListLegacySerialsQuerySchema.parse(query);
  return callList(session, listQuery(PATH + '/legacy-serials', parsed), LegacySerialViewSchema);
}
