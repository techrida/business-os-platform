// Entity-wide quantities still outstanding on issued purchase orders (P7 unit S36).
import { purchaseOrderLines, purchaseOrders, receiptLines, receipts } from '@bos/db';
import { Dec } from '@bos/money-rules';
import { and, eq, inArray, sql } from 'drizzle-orm';

import type { Db, DbTransaction } from '../../../../platform/db/db.module';
import type { TxScope } from '../../../../platform/db/tx';

export const ON_ORDER_PO_STATUSES = ['issued', 'partially_received', 'amendment_pending'] as const;

/** Quantity on order per item: issued purchase order lines less cancelled and received. */
export async function onOrderQuantities(
  q: Db | DbTransaction,
  scope: TxScope,
  itemIds: readonly string[],
): Promise<Map<string, string>> {
  if (itemIds.length === 0) return new Map();

  const lines = await q
    .select({
      id: purchaseOrderLines.id,
      itemId: purchaseOrderLines.itemId,
      orderedQuantity: purchaseOrderLines.orderedQuantity,
      cancelledQuantity: purchaseOrderLines.cancelledQuantity,
    })
    .from(purchaseOrderLines)
    .innerJoin(
      purchaseOrders,
      and(
        eq(purchaseOrders.tenantId, purchaseOrderLines.tenantId),
        eq(purchaseOrders.organizationId, purchaseOrderLines.organizationId),
        eq(purchaseOrders.id, purchaseOrderLines.purchaseOrderId),
      ),
    )
    .where(
      and(
        eq(purchaseOrderLines.tenantId, scope.tenantId),
        eq(purchaseOrderLines.organizationId, scope.organizationId),
        eq(purchaseOrders.tenantId, scope.tenantId),
        eq(purchaseOrders.organizationId, scope.organizationId),
        inArray(purchaseOrderLines.itemId, [...itemIds]),
        inArray(purchaseOrders.status, [...ON_ORDER_PO_STATUSES]),
      ),
    );
  if (lines.length === 0) return new Map();

  const received = await q
    .select({
      poLineId: receiptLines.poLineId,
      quantity: sql<string>`sum(${receiptLines.quantity})`,
    })
    .from(receiptLines)
    .innerJoin(
      receipts,
      and(
        eq(receipts.tenantId, receiptLines.tenantId),
        eq(receipts.organizationId, receiptLines.organizationId),
        eq(receipts.id, receiptLines.receiptId),
      ),
    )
    .where(
      and(
        eq(receiptLines.tenantId, scope.tenantId),
        eq(receiptLines.organizationId, scope.organizationId),
        eq(receipts.tenantId, scope.tenantId),
        eq(receipts.organizationId, scope.organizationId),
        inArray(
          receiptLines.poLineId,
          lines.map((line) => line.id),
        ),
        inArray(receipts.status, ['confirmed', 'reversed']),
      ),
    )
    .groupBy(receiptLines.poLineId);

  const receivedByLine = new Map(received.map((row) => [row.poLineId, row.quantity]));
  const totals = new Map<string, Dec>();
  for (const line of lines) {
    if (!line.itemId) continue;
    const open = Dec.max(
      new Dec(line.orderedQuantity)
        .minus(line.cancelledQuantity)
        .minus(receivedByLine.get(line.id) ?? 0),
      0,
    );
    totals.set(line.itemId, (totals.get(line.itemId) ?? new Dec(0)).plus(open));
  }
  return new Map([...totals].map(([id, quantity]) => [id, quantity.toFixed(4)]));
}
