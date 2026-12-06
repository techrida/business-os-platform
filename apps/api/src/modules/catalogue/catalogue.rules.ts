// Pure rules of the item catalogue (P7 S20): the item shape, the price in force and the retired-item error.
import type { CatalogItemType, Currency } from '@bos/contracts';
import type { catalogItems } from '@bos/db';
import { UnprocessableEntityException } from '@nestjs/common';

export const ITEM_AUDIT_ENTITY = 'catalog_items';
export const CATEGORY_AUDIT_ENTITY = 'catalog_categories';

export type ItemRow = typeof catalogItems.$inferSelect;
export type ShapeInput = Pick<
  ItemRow,
  'itemType' | 'tracking' | 'hsCode' | 'categoryId' | 'standardCost'
>;

/** null when the shape is allowed; else the message for 422. */
export function checkItemShape(_item: ShapeInput): string | null {
  throw new Error('not implemented');
}

export function kindOf(_itemType: CatalogItemType): 'goods' | 'service' {
  throw new Error('not implemented');
}

/** The price in force on `day` per currency: newest effectiveFrom <= day. */
export function priceInForce(
  _prices: readonly { currency: string; unitPrice: string; effectiveFrom: string }[],
  _currency: string,
  _day: string,
): { currency: Currency; unitPrice: string } | null {
  throw new Error('not implemented');
}

/** For S25 and later units: a new document line naming a retired item. S20 does not raise it. */
export function itemRetiredError(_code: string): UnprocessableEntityException {
  throw new Error('not implemented');
}
