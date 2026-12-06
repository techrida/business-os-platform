import 'server-only';

import type {
  AddCatalogItemPriceBody,
  CatalogCategoryView,
  CatalogItemListItem,
  CatalogItemOptions,
  CatalogItemType,
  CatalogItemView,
  CatalogStatus,
  CreateCatalogCategoryBody,
  CreateCatalogItemBody,
  UpdateCatalogCategoryBody,
  UpdateCatalogItemBody,
} from '@bos/contracts';

import type { Session } from './session';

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

const todo = (): never => {
  throw new Error('not implemented');
};

export function listCatalogItems(
  _session: Session,
  _params: ItemListParams,
): Promise<{ items: CatalogItemListItem[]; total: number }> {
  return todo();
}
export function getCatalogItem(_session: Session, _id: string): Promise<CatalogItemView> {
  return todo();
}
export function createCatalogItem(
  _session: Session,
  _body: CreateCatalogItemBody,
  _idempotencyKey: string,
): Promise<CatalogItemView> {
  return todo();
}
export function updateCatalogItem(
  _session: Session,
  _id: string,
  _body: UpdateCatalogItemBody,
  _idempotencyKey: string,
): Promise<CatalogItemView> {
  return todo();
}
export function setCatalogItemStatus(
  _session: Session,
  _id: string,
  _action: 'retire' | 'restore',
  _expectedVersion: number,
  _idempotencyKey: string,
): Promise<CatalogItemView> {
  return todo();
}
export function addCatalogItemPrice(
  _session: Session,
  _id: string,
  _body: AddCatalogItemPriceBody,
  _idempotencyKey: string,
): Promise<CatalogItemView> {
  return todo();
}
export function getCatalogItemOptions(_session: Session): Promise<CatalogItemOptions> {
  return todo();
}
export function listCatalogCategories(
  _session: Session,
  _status?: readonly CatalogStatus[],
): Promise<CatalogCategoryView[]> {
  return todo();
}
export function createCatalogCategory(
  _session: Session,
  _body: CreateCatalogCategoryBody,
  _idempotencyKey: string,
): Promise<CatalogCategoryView> {
  return todo();
}
export function updateCatalogCategory(
  _session: Session,
  _id: string,
  _body: UpdateCatalogCategoryBody,
  _idempotencyKey: string,
): Promise<CatalogCategoryView> {
  return todo();
}
