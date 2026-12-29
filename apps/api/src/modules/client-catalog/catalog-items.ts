// The catalogue items a portal may show and a quote request may name: active, sellable (is_sold) items with
// their category, unit and current price in one currency. Shared by Client access items and the portal catalog.
import { type Currency } from '@bos/contracts';
import { catalogCategories, catalogItemPrices, catalogItems, salesUnits } from '@bos/db';
import { and, asc, eq, inArray } from 'drizzle-orm';

import type { DbTransaction } from '../../platform/db/db.module';
import type { TxScope } from '../../platform/db/tx';
import { kindOf, priceInForce } from '../catalogue/catalogue.rules';
import { kathmanduDay } from '../quotations/reference/reference.types';

export interface SellableCatalogItem {
  id: string;
  code: string;
  name: string;
  categoryName: string | null;
  unitName: string;
  /** The price in force today for `currencyCode`, or null when the item has none yet. */
  unitPrice: string | null;
  currencyCode: Currency;
  hsCode: string | null;
  defaultTaxCodeId: string | null;
  supplyKind: 'goods' | 'service';
}

/**
 * Active items sold by the tenant on `day`, newest price in force per item. Tenant-wide, so every read filters
 * tenant_id; the caller's transaction supplies the RLS scope.
 */
export async function loadSellableCatalog(
  tx: DbTransaction,
  scope: TxScope,
  currency: Currency = 'NPR',
  day: string = kathmanduDay(new Date()),
): Promise<SellableCatalogItem[]> {
  const rows = await tx
    .select({
      id: catalogItems.id,
      code: catalogItems.code,
      name: catalogItems.name,
      itemType: catalogItems.itemType,
      hsCode: catalogItems.hsCode,
      defaultTaxCodeId: catalogItems.defaultTaxCodeId,
      categoryName: catalogCategories.name,
      unitName: salesUnits.code,
    })
    .from(catalogItems)
    .innerJoin(
      salesUnits,
      and(eq(salesUnits.tenantId, catalogItems.tenantId), eq(salesUnits.id, catalogItems.unitId)),
    )
    .leftJoin(
      catalogCategories,
      and(
        eq(catalogCategories.tenantId, catalogItems.tenantId),
        eq(catalogCategories.id, catalogItems.categoryId),
      ),
    )
    .where(
      and(
        eq(catalogItems.tenantId, scope.tenantId),
        eq(catalogItems.status, 'active'),
        eq(catalogItems.isSold, true),
      ),
    )
    .orderBy(asc(catalogItems.name), asc(catalogItems.code));
  if (rows.length === 0) return [];
  const ids = rows.map((row) => row.id);
  const prices = await tx
    .select({
      itemId: catalogItemPrices.itemId,
      currency: catalogItemPrices.currency,
      unitPrice: catalogItemPrices.unitPrice,
      effectiveFrom: catalogItemPrices.effectiveFrom,
    })
    .from(catalogItemPrices)
    .where(
      and(
        eq(catalogItemPrices.tenantId, scope.tenantId),
        eq(catalogItemPrices.currency, currency),
        inArray(catalogItemPrices.itemId, ids),
      ),
    );
  const byItem = new Map<string, typeof prices>();
  for (const price of prices) {
    const list = byItem.get(price.itemId) ?? [];
    list.push(price);
    byItem.set(price.itemId, list);
  }
  return rows.map((row) => ({
    id: row.id,
    code: row.code,
    name: row.name,
    categoryName: row.categoryName,
    unitName: row.unitName,
    unitPrice: priceInForce(byItem.get(row.id) ?? [], currency, day)?.unitPrice ?? null,
    currencyCode: currency,
    hsCode: row.hsCode,
    defaultTaxCodeId: row.defaultTaxCodeId,
    supplyKind: kindOf(row.itemType),
  }));
}
