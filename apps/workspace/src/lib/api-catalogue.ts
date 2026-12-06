import 'server-only';

import {
  CatalogCategoryViewSchema,
  CatalogItemListItemSchema,
  CatalogItemOptionsSchema,
  CatalogItemViewSchema,
  type AddCatalogItemPriceBody,
  type CatalogCategoryView,
  type CatalogItemListItem,
  type CatalogItemOptions,
  type CatalogItemType,
  type CatalogItemView,
  type CatalogStatus,
  type CreateCatalogCategoryBody,
  type CreateCatalogItemBody,
  type UpdateCatalogCategoryBody,
  type UpdateCatalogItemBody,
} from '@bos/contracts';
import { z } from 'zod';

import { call, callList, jsonInit, seg } from './api-procurement';
import type { Session } from './session';

/**
 * Typed calls from the workspace BFF to the item catalogue (`/v1/catalogue`): items with their dated prices, and
 * item categories. Server-only: every call carries the user's access token. Answers are parsed with the contract
 * schemas, so a drifted answer fails here (502). Writes take the Idempotency-Key as a required argument; edits and
 * status changes carry the version the person saw.
 */

const ITEMS = '/v1/catalogue/items';
const CATEGORIES = '/v1/catalogue/categories';

export interface ItemListParams {
  q?: string;
  itemType?: readonly CatalogItemType[];
  categoryId?: readonly string[];
  status?: readonly CatalogStatus[];
  isSold?: boolean;
  isPurchased?: boolean;
  limit: number;
  offset: number;
}

/** `GET /v1/catalogue/items`: one page and the total of all matches (`X-Total-Count`). */
export function listCatalogItems(
  session: Session,
  params: ItemListParams,
): Promise<{ items: CatalogItemListItem[]; total: number }> {
  const query = new URLSearchParams();
  if (params.q !== undefined && params.q !== '') query.append('q', params.q);
  for (const value of params.itemType ?? []) query.append('itemType', value);
  for (const value of params.categoryId ?? []) query.append('categoryId', value);
  for (const value of params.status ?? []) query.append('status', value);
  if (params.isSold !== undefined) query.append('isSold', String(params.isSold));
  if (params.isPurchased !== undefined) query.append('isPurchased', String(params.isPurchased));
  query.append('limit', String(params.limit));
  query.append('offset', String(params.offset));
  return callList(session, `${ITEMS}?${query.toString()}`, CatalogItemListItemSchema);
}

/** `GET /v1/catalogue/items/:id`: a retired item still answers. */
export function getCatalogItem(session: Session, id: string): Promise<CatalogItemView> {
  return call(session, `${ITEMS}/${seg(id)}`, CatalogItemViewSchema);
}

/** `POST /v1/catalogue/items`. */
export function createCatalogItem(
  session: Session,
  body: CreateCatalogItemBody,
  idempotencyKey: string,
): Promise<CatalogItemView> {
  return call(session, ITEMS, CatalogItemViewSchema, jsonInit('POST', body, idempotencyKey));
}

/** `PATCH /v1/catalogue/items/:id`: `null` clears an optional field. */
export function updateCatalogItem(
  session: Session,
  id: string,
  body: UpdateCatalogItemBody,
  idempotencyKey: string,
): Promise<CatalogItemView> {
  return call(
    session,
    `${ITEMS}/${seg(id)}`,
    CatalogItemViewSchema,
    jsonInit('PATCH', body, idempotencyKey),
  );
}

/** `POST /v1/catalogue/items/:id/retire` or `/restore`. */
export function setCatalogItemStatus(
  session: Session,
  id: string,
  action: 'retire' | 'restore',
  expectedVersion: number,
  idempotencyKey: string,
): Promise<CatalogItemView> {
  return call(
    session,
    `${ITEMS}/${seg(id)}/${seg(action)}`,
    CatalogItemViewSchema,
    jsonInit('POST', { expectedVersion }, idempotencyKey),
  );
}

/** `POST /v1/catalogue/items/:id/prices`: prices are added, never changed. */
export function addCatalogItemPrice(
  session: Session,
  id: string,
  body: AddCatalogItemPriceBody,
  idempotencyKey: string,
): Promise<CatalogItemView> {
  return call(
    session,
    `${ITEMS}/${seg(id)}/prices`,
    CatalogItemViewSchema,
    jsonInit('POST', body, idempotencyKey),
  );
}

/** `GET /v1/catalogue/item-options`: the units and tax codes the item form offers. */
export function getCatalogItemOptions(session: Session): Promise<CatalogItemOptions> {
  return call(session, '/v1/catalogue/item-options', CatalogItemOptionsSchema);
}

/** `GET /v1/catalogue/categories`: every category, or only those in the given statuses. */
export function listCatalogCategories(
  session: Session,
  status?: readonly CatalogStatus[],
): Promise<CatalogCategoryView[]> {
  const query = new URLSearchParams();
  for (const value of status ?? []) query.append('status', value);
  const text = query.toString();
  return call(
    session,
    text === '' ? CATEGORIES : `${CATEGORIES}?${text}`,
    z.array(CatalogCategoryViewSchema),
  );
}

/** `POST /v1/catalogue/categories`. */
export function createCatalogCategory(
  session: Session,
  body: CreateCatalogCategoryBody,
  idempotencyKey: string,
): Promise<CatalogCategoryView> {
  return call(
    session,
    CATEGORIES,
    CatalogCategoryViewSchema,
    jsonInit('POST', body, idempotencyKey),
  );
}

/** `PATCH /v1/catalogue/categories/:id`: name, parent or status. */
export function updateCatalogCategory(
  session: Session,
  id: string,
  body: UpdateCatalogCategoryBody,
  idempotencyKey: string,
): Promise<CatalogCategoryView> {
  return call(
    session,
    `${CATEGORIES}/${seg(id)}`,
    CatalogCategoryViewSchema,
    jsonInit('PATCH', body, idempotencyKey),
  );
}
