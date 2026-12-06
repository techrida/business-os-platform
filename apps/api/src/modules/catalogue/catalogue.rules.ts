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
export function checkItemShape(item: ShapeInput): string | null {
  if (item.tracking !== 'none' && item.itemType !== 'stock')
    return 'Only stock items can track serial numbers or batches.';
  if (item.itemType === 'stock' && item.categoryId === null)
    return 'Choose a category for a stock item.';
  if (item.hsCode !== null && item.itemType === 'service') return 'A service has no HS code.';
  if (item.standardCost !== null && item.itemType === 'stock')
    return "A stock item's cost comes from its stock, not a standard cost.";
  return null;
}

export function kindOf(itemType: CatalogItemType): 'goods' | 'service' {
  return itemType === 'service' ? 'service' : 'goods';
}

/** The price in force on `day` per currency: newest effectiveFrom <= day. */
export function priceInForce(
  prices: readonly { currency: string; unitPrice: string; effectiveFrom: string }[],
  currency: string,
  day: string,
): { currency: Currency; unitPrice: string } | null {
  let best: { unitPrice: string; effectiveFrom: string } | null = null;
  for (const price of prices) {
    if (price.currency !== currency || price.effectiveFrom > day) continue;
    if (best === null || price.effectiveFrom > best.effectiveFrom) best = price;
  }
  return best === null ? null : { currency: currency as Currency, unitPrice: best.unitPrice };
}

/** For S25 and later units: a new document line naming a retired item. S20 does not raise it. */
export function itemRetiredError(code: string): UnprocessableEntityException {
  return new UnprocessableEntityException({
    code: 'item_retired',
    message: `Item ${code} is retired. Choose an active item.`,
  });
}

/** An item row for an audit event, its cost under the column name the trail's cost redaction strips. */
export function itemAuditImage(row: ItemRow): Record<string, unknown> {
  const { standardCost, ...rest } = row;
  return { ...rest, standard_cost: standardCost };
}
