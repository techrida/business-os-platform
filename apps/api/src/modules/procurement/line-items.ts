// The catalogue item on a purchase line (unit S25): the facts a line takes from its item, and the rules that refuse an
// item a line may not name. All reads go through the caller's transaction: catalog_items has the tenant row rule, so a
// read on the bare pool sees no row at all (plan/units/S25.md section 8b).
import { catalogItems, salesUnits } from '@bos/db';
import { BadRequestException, type HttpException } from '@nestjs/common';
import { and, eq, inArray } from 'drizzle-orm';

import type { DbTransaction } from '../../platform/db/db.module';
import { itemRetiredError } from '../catalogue/catalogue.rules';

export interface LineItemFacts {
  id: string;
  code: string;
  name: string;
  itemType: 'stock' | 'non_stock' | 'service';
  tracking: 'none' | 'serial' | 'batch';
  unitCode: string;
  status: 'active' | 'retired';
  isPurchased: boolean;
}

/** The kind of the line an item goes on: a request's type, or an order line's kind. */
export type ItemLineKind = 'goods' | 'service' | 'mixed';

/**
 * Why `item` may not go on a line of `kind`, or null.
 *
 * `isNew` marks the links a person is choosing now: every item a new request names, each occurrence an edit adds
 * beyond the count the record already retains, and a deliberate change of an order line's item. A kept original
 * occurrence is not new, so an item retired or unbought since it was chosen does not refuse that edit.
 */
export function lineItemRefusal(
  item: LineItemFacts,
  kind: ItemLineKind,
  isNew: boolean,
): HttpException | null {
  // A retired item the record already names stays: only a new choice is refused.
  if (isNew && item.status === 'retired') return itemRetiredError(item.code);
  if (isNew && !item.isPurchased) {
    return new BadRequestException({
      code: 'bad_request',
      message: `Item ${item.code} is not marked as bought. Choose another item.`,
    });
  }
  if (kind === 'service' && item.itemType !== 'service') {
    return new BadRequestException({
      code: 'bad_request',
      message: 'A service line takes a service item.',
    });
  }
  if (kind === 'goods' && item.itemType === 'service') {
    return new BadRequestException({
      code: 'bad_request',
      message: 'A goods line takes a goods item, not a service.',
    });
  }
  return null;
}

/** Loads the named items of the tenant inside `tx` and refuses any that may not go on its line. */
export async function resolveLineItems(
  tx: DbTransaction,
  tenantId: string,
  wanted: readonly { itemId: string; kind: ItemLineKind }[],
  keep: ReadonlySet<string>,
): Promise<Map<string, LineItemFacts>> {
  const ids = [...new Set(wanted.map((w) => w.itemId))];
  if (ids.length === 0) return new Map();
  const rows = await tx
    .select({
      id: catalogItems.id,
      code: catalogItems.code,
      name: catalogItems.name,
      itemType: catalogItems.itemType,
      tracking: catalogItems.tracking,
      unitCode: salesUnits.code,
      status: catalogItems.status,
      isPurchased: catalogItems.isPurchased,
    })
    .from(catalogItems)
    .innerJoin(
      salesUnits,
      and(eq(salesUnits.tenantId, catalogItems.tenantId), eq(salesUnits.id, catalogItems.unitId)),
    )
    .where(and(eq(catalogItems.tenantId, tenantId), inArray(catalogItems.id, ids)));
  const items = new Map(rows.map((r) => [r.id, r]));
  for (const w of wanted) {
    const item = items.get(w.itemId);
    if (item === undefined) {
      throw new BadRequestException({ code: 'bad_request', message: 'Unknown item' });
    }
    const refusal = lineItemRefusal(item, w.kind, !keep.has(w.itemId));
    if (refusal !== null) throw refusal;
  }
  return items;
}

/** id -> code for the given items, any status. Empty input reads nothing. */
export async function itemCodesOf(
  tx: DbTransaction,
  tenantId: string,
  itemIds: readonly string[],
): Promise<Map<string, string>> {
  if (itemIds.length === 0) return new Map();
  const rows = await tx
    .select({ id: catalogItems.id, code: catalogItems.code })
    .from(catalogItems)
    .where(
      and(eq(catalogItems.tenantId, tenantId), inArray(catalogItems.id, [...new Set(itemIds)])),
    );
  return new Map(rows.map((r) => [r.id, r.code]));
}
