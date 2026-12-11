// Values for a new quotation line taken from a catalogue item (C13), and the check that draft bodies name only real,
// usable items. Reads Supply's catalogue tables on the caller's transaction (they have row-level security, so a
// bare pool read sees nothing). The line keeps copies: a later item change never reaches it.
import { type Currency, type QuotationLineFromItem } from '@bos/contracts';
import { catalogItemPrices, catalogItems, salesUnits } from '@bos/db';
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { and, eq, inArray } from 'drizzle-orm';

import type { Principal } from '../../../platform/authz/principal';
import type { DbTransaction } from '../../../platform/db/db.module';
import type { TxScope } from '../../../platform/db/tx';
import { kindOf, priceInForce } from '../../catalogue/catalogue.rules';
import { kathmanduDay } from '../reference/reference.types';
import { canReadCost } from './cost-visibility';

export const ITEM_NOT_FOUND_MESSAGE = 'The item was not found in the catalogue.';
export const ITEM_RETIRED_MESSAGE = 'This catalogue item is retired.';

export async function lineFromItem(
  tx: DbTransaction,
  scope: TxScope,
  principal: Principal,
  input: { catalogItemId: string; currency: Currency },
): Promise<QuotationLineFromItem> {
  const [row] = await tx
    .select({ item: catalogItems, unitCode: salesUnits.code })
    .from(catalogItems)
    .innerJoin(
      salesUnits,
      and(eq(salesUnits.tenantId, catalogItems.tenantId), eq(salesUnits.id, catalogItems.unitId)),
    )
    .where(
      and(eq(catalogItems.tenantId, scope.tenantId), eq(catalogItems.id, input.catalogItemId)),
    );
  if (row === undefined) {
    throw new NotFoundException({ code: 'not_found', message: ITEM_NOT_FOUND_MESSAGE });
  }
  if (row.item.status === 'retired') {
    throw new ConflictException({ code: 'catalog_item_retired', message: ITEM_RETIRED_MESSAGE });
  }
  const prices = await tx
    .select({
      currency: catalogItemPrices.currency,
      unitPrice: catalogItemPrices.unitPrice,
      effectiveFrom: catalogItemPrices.effectiveFrom,
    })
    .from(catalogItemPrices)
    .where(
      and(
        eq(catalogItemPrices.tenantId, scope.tenantId),
        eq(catalogItemPrices.itemId, row.item.id),
        eq(catalogItemPrices.currency, input.currency),
      ),
    );
  const price = priceInForce(prices, input.currency, kathmanduDay(new Date()));
  const supplyKind = kindOf(row.item.itemType);
  const unitCost =
    canReadCost(principal) && row.item.itemType !== 'stock' ? row.item.standardCost : null;
  return {
    catalogItemId: row.item.id,
    description: row.item.name,
    uom: row.unitCode,
    unitPrice: price?.unitPrice ?? null,
    taxCodeId: row.item.defaultTaxCodeId,
    hsCode: supplyKind === 'goods' ? row.item.hsCode : null,
    supplyKind,
    unitCost,
  };
}

/** 400 catalog_item_not_found / 409 catalog_item_retired for the first offending line; `kept` = ids already saved. */
export async function assertCatalogItems(
  tx: DbTransaction,
  scope: TxScope,
  lines: readonly { catalogItemId?: string | null | undefined }[],
  kept: ReadonlySet<string>,
): Promise<void> {
  const ids = [
    ...new Set(lines.flatMap((line) => (line.catalogItemId ? [line.catalogItemId] : []))),
  ];
  if (ids.length === 0) return;
  const rows = await tx
    .select({ id: catalogItems.id, status: catalogItems.status })
    .from(catalogItems)
    .where(and(eq(catalogItems.tenantId, scope.tenantId), inArray(catalogItems.id, ids)));
  const byId = new Map(rows.map((row) => [row.id, row.status]));
  lines.forEach((line, i) => {
    if (!line.catalogItemId) return;
    if (!byId.has(line.catalogItemId)) {
      throw new BadRequestException({
        code: 'catalog_item_not_found',
        message: ITEM_NOT_FOUND_MESSAGE,
        details: { lineNo: String(i + 1) },
      });
    }
    if (byId.get(line.catalogItemId) === 'retired' && !kept.has(line.catalogItemId)) {
      throw new ConflictException({
        code: 'catalog_item_retired',
        message: ITEM_RETIRED_MESSAGE,
        details: { lineNo: String(i + 1) },
      });
    }
  });
}
