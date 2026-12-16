// Document numbers for stock screens (P7 unit S22; read by S23 and S24). One reader per source type. A document unit
// that adds a stock source type adds its reader here in its own PR: one function and one line in the map.
import type { StockMovementSourceType } from '@bos/contracts';
import {
  deliveryOrders,
  receipts,
  stockAdjustments,
  stockIssues,
  stockReturns,
  stockTransfers,
  vendorBills,
} from '@bos/db';
import { and, eq, inArray } from 'drizzle-orm';

import type { DbTransaction, TxScope } from '../../../platform/db/tx';

export type SourceNumberReader = (
  tx: DbTransaction,
  scope: TxScope,
  sourceIds: readonly string[],
) => Promise<Map<string, string>>;

export async function receiptNumbers(
  tx: DbTransaction,
  scope: TxScope,
  sourceIds: readonly string[],
): Promise<Map<string, string>> {
  if (sourceIds.length === 0) return new Map();
  const rows = await tx
    .select({ id: receipts.id, number: receipts.number })
    .from(receipts)
    .where(
      and(
        eq(receipts.tenantId, scope.tenantId),
        eq(receipts.organizationId, scope.organizationId),
        inArray(receipts.id, [...sourceIds]),
      ),
    );
  return new Map(rows.map((r) => [r.id, r.number]));
}

export async function deliveryOrderNumbers(
  tx: DbTransaction,
  scope: TxScope,
  sourceIds: readonly string[],
): Promise<Map<string, string>> {
  if (sourceIds.length === 0) return new Map();
  const rows = await tx
    .select({ id: deliveryOrders.id, number: deliveryOrders.number })
    .from(deliveryOrders)
    .where(
      and(
        eq(deliveryOrders.tenantId, scope.tenantId),
        eq(deliveryOrders.organizationId, scope.organizationId),
        inArray(deliveryOrders.id, [...sourceIds]),
      ),
    );
  return new Map(rows.flatMap((r) => (r.number === null ? [] : [[r.id, r.number] as const])));
}

export async function stockIssueNumbers(
  tx: DbTransaction,
  scope: TxScope,
  sourceIds: readonly string[],
): Promise<Map<string, string>> {
  if (sourceIds.length === 0) return new Map();
  const rows = await tx
    .select({ id: stockIssues.id, number: stockIssues.number })
    .from(stockIssues)
    .where(
      and(
        eq(stockIssues.tenantId, scope.tenantId),
        eq(stockIssues.organizationId, scope.organizationId),
        inArray(stockIssues.id, [...sourceIds]),
      ),
    );
  return new Map(rows.flatMap((r) => (r.number === null ? [] : [[r.id, r.number] as const])));
}

export async function vendorBillNumbers(
  tx: DbTransaction,
  scope: TxScope,
  sourceIds: readonly string[],
): Promise<Map<string, string>> {
  if (sourceIds.length === 0) return new Map();
  const rows = await tx
    .select({ id: vendorBills.id, number: vendorBills.number })
    .from(vendorBills)
    .where(
      and(
        eq(vendorBills.tenantId, scope.tenantId),
        eq(vendorBills.organizationId, scope.organizationId),
        inArray(vendorBills.id, [...sourceIds]),
      ),
    );
  return new Map(rows.flatMap((r) => (r.number === null ? [] : [[r.id, r.number] as const])));
}

export async function stockTransferNumbers(
  tx: DbTransaction,
  scope: TxScope,
  sourceIds: readonly string[],
): Promise<Map<string, string>> {
  if (sourceIds.length === 0) return new Map();
  const rows = await tx
    .select({ id: stockTransfers.id, number: stockTransfers.number })
    .from(stockTransfers)
    .where(
      and(
        eq(stockTransfers.tenantId, scope.tenantId),
        eq(stockTransfers.organizationId, scope.organizationId),
        inArray(stockTransfers.id, [...sourceIds]),
      ),
    );
  return new Map(
    rows.flatMap((row) => (row.number === null ? [] : [[row.id, row.number] as const])),
  );
}

export async function stockAdjustmentNumbers(
  tx: DbTransaction,
  scope: TxScope,
  sourceIds: readonly string[],
): Promise<Map<string, string>> {
  if (sourceIds.length === 0) return new Map();
  const rows = await tx
    .select({ id: stockAdjustments.id, number: stockAdjustments.number })
    .from(stockAdjustments)
    .where(
      and(
        eq(stockAdjustments.tenantId, scope.tenantId),
        eq(stockAdjustments.organizationId, scope.organizationId),
        inArray(stockAdjustments.id, [...sourceIds]),
      ),
    );
  return new Map(rows.flatMap((r) => (r.number === null ? [] : [[r.id, r.number] as const])));
}

export async function stockReturnNumbers(
  tx: DbTransaction,
  scope: TxScope,
  sourceIds: readonly string[],
): Promise<Map<string, string>> {
  if (sourceIds.length === 0) return new Map();
  const rows = await tx
    .select({ id: stockReturns.id, number: stockReturns.number })
    .from(stockReturns)
    .where(
      and(
        eq(stockReturns.tenantId, scope.tenantId),
        eq(stockReturns.organizationId, scope.organizationId),
        inArray(stockReturns.id, [...sourceIds]),
      ),
    );
  return new Map(rows.flatMap((r) => (r.number === null ? [] : [[r.id, r.number] as const])));
}

export const SOURCE_NUMBER_READERS: Partial<Record<StockMovementSourceType, SourceNumberReader>> = {
  receipt: receiptNumbers,
  delivery_order: deliveryOrderNumbers,
  stock_transfer: stockTransferNumbers,
  stock_issue: stockIssueNumbers,
  vendor_bill: vendorBillNumbers,
  stock_adjustment: stockAdjustmentNumbers,
  stock_return: stockReturnNumbers,
};

/** Numbers for many (sourceType, sourceId) pairs: one reader call per type; a type without a reader gives no entry. Key `<sourceType>:<sourceId>`. */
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
    const reader = SOURCE_NUMBER_READERS[sourceType];
    if (!reader) continue;
    for (const [id, number] of await reader(tx, scope, [...ids]))
      out.set(`${sourceType}:${id}`, number);
  }
  return out;
}
