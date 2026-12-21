// Document numbers for stock screens (P7 unit S22; read by S23 and S24). One reader per source type. A document unit
// that adds a stock source type adds its reader here in its own PR: one function and one line in the map.
import type { StockMovementSourceType } from '@bos/contracts';
import {
  deliveryOrders,
  receipts,
  scoped,
  stockAdjustments,
  stockIssues,
  stockReturns,
  stockTransfers,
  vendorBills,
} from '@bos/db';
import { inArray } from 'drizzle-orm';

import type { DbTransaction, TxScope } from '../../../platform/db/tx';

const SOURCE_NUMBER_TABLES = {
  receipt: receipts,
  delivery_order: deliveryOrders,
  stock_transfer: stockTransfers,
  stock_issue: stockIssues,
  vendor_bill: vendorBills,
  stock_adjustment: stockAdjustments,
  stock_return: stockReturns,
} as const satisfies Record<StockMovementSourceType, unknown>;

type NumberedTable = (typeof SOURCE_NUMBER_TABLES)[StockMovementSourceType];

async function readTableNumbers(
  tx: DbTransaction,
  scope: TxScope,
  table: NumberedTable,
  sourceIds: readonly string[],
): Promise<Map<string, string>> {
  if (sourceIds.length === 0) return new Map();
  const rows = await tx
    .select({ id: table.id, number: table.number })
    .from(table)
    .where(scoped(scope).where(table, inArray(table.id, [...sourceIds])));
  return new Map(rows.flatMap((r) => (r.number === null ? [] : [[r.id, r.number] as const])));
}

/** Numbers for many (sourceType, sourceId) pairs: one query per type. Key `<sourceType>:<sourceId>`. */
export async function sourceNumbers(
  tx: DbTransaction,
  scope: TxScope,
  refs: readonly { sourceType: StockMovementSourceType; sourceId: string }[],
): Promise<Map<string, string>> {
  const idsByType = new Map<StockMovementSourceType, Set<string>>();
  for (const ref of refs) {
    const ids = idsByType.get(ref.sourceType) ?? new Set<string>();
    ids.add(ref.sourceId);
    idsByType.set(ref.sourceType, ids);
  }
  const out = new Map<string, string>();
  for (const [sourceType, ids] of idsByType) {
    const table = SOURCE_NUMBER_TABLES[sourceType];
    for (const [id, number] of await readTableNumbers(tx, scope, table, [...ids]))
      out.set(`${sourceType}:${id}`, number);
  }
  return out;
}
