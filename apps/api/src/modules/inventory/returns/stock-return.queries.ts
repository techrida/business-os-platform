import { catalogItems, scoped, stockReturnLines, stockReturns, stockReturnSerials } from '@bos/db';
import { Dec } from '@bos/money-rules';
import { UnprocessableEntityException } from '@nestjs/common';
import { and, eq, inArray, ne, sql } from 'drizzle-orm';

import type { DbTransaction, TxScope } from '../../../platform/db/tx';
import { lockVersionedRow } from '../_shared/lock';
import { badRequest, invalidTransition, notFound } from './stock-return.rules';

export function lockStockReturn(
  tx: DbTransaction,
  scope: TxScope,
  id: string,
  expectedVersion?: number,
) {
  return lockVersionedRow(tx, stockReturns, scope, id, {
    ...(expectedVersion === undefined ? {} : { expectedVersion }),
    notFoundError: () => notFound('Return'),
  });
}

export async function bumpStockReturn(
  tx: DbTransaction,
  scope: TxScope,
  id: string,
  set: Partial<typeof stockReturns.$inferInsert>,
  now: Date,
): Promise<void> {
  await tx
    .update(stockReturns)
    .set({ ...set, version: sql`${stockReturns.version} + 1`, updatedAt: now })
    .where(scoped(scope).where(stockReturns, eq(stockReturns.id, id)));
}

export async function liveReturned(
  tx: DbTransaction,
  scope: TxScope,
  kind: 'customer' | 'vendor',
  sourceLineIds: readonly string[],
  excludeReturnId: string | null = null,
): Promise<Map<string, string>> {
  if (sourceLineIds.length === 0) return new Map();
  const column =
    kind === 'customer' ? stockReturnLines.deliveryOrderLineId : stockReturnLines.receiptLineId;
  const rows = await tx
    .select({
      sourceLineId: column,
      total: sql<string>`sum(${stockReturnLines.quantity})`,
    })
    .from(stockReturnLines)
    .innerJoin(
      stockReturns,
      and(
        eq(stockReturns.tenantId, stockReturnLines.tenantId),
        eq(stockReturns.organizationId, stockReturnLines.organizationId),
        eq(stockReturns.id, stockReturnLines.stockReturnId),
      ),
    )
    .where(
      and(
        eq(stockReturnLines.tenantId, scope.tenantId),
        eq(stockReturnLines.organizationId, scope.organizationId),
        inArray(column, [...sourceLineIds]),
        eq(stockReturns.kind, kind),
        ne(stockReturns.status, 'cancelled'),
        ...(excludeReturnId === null ? [] : [ne(stockReturnLines.stockReturnId, excludeReturnId)]),
      ),
    )
    .groupBy(column);
  return new Map(
    rows.flatMap((r) =>
      r.sourceLineId === null || r.total === null ? [] : [[r.sourceLineId, r.total] as const],
    ),
  );
}

export async function liveReturnedSerials(
  tx: DbTransaction,
  scope: TxScope,
  kind: 'customer' | 'vendor',
  serialIds: readonly string[],
  excludeReturnId: string | null = null,
): Promise<Set<string>> {
  if (serialIds.length === 0) return new Set();
  const rows = await tx
    .select({ serialId: stockReturnSerials.serialId })
    .from(stockReturnSerials)
    .innerJoin(
      stockReturnLines,
      and(
        eq(stockReturnLines.tenantId, stockReturnSerials.tenantId),
        eq(stockReturnLines.organizationId, stockReturnSerials.organizationId),
        eq(stockReturnLines.id, stockReturnSerials.stockReturnLineId),
      ),
    )
    .innerJoin(
      stockReturns,
      and(
        eq(stockReturns.tenantId, stockReturnLines.tenantId),
        eq(stockReturns.organizationId, stockReturnLines.organizationId),
        eq(stockReturns.id, stockReturnLines.stockReturnId),
      ),
    )
    .where(
      and(
        eq(stockReturnSerials.tenantId, scope.tenantId),
        eq(stockReturnSerials.organizationId, scope.organizationId),
        inArray(stockReturnSerials.serialId, [...serialIds]),
        eq(stockReturns.kind, kind),
        ne(stockReturns.status, 'cancelled'),
        ...(excludeReturnId === null ? [] : [ne(stockReturnLines.stockReturnId, excludeReturnId)]),
      ),
    );
  return new Set(rows.map((r) => r.serialId));
}

export async function loadWaitingVendorReturnLine(
  tx: DbTransaction,
  scope: TxScope,
  sourceReturnLineId: string,
) {
  const [line] = await tx
    .select({
      id: stockReturnLines.id,
      itemId: stockReturnLines.itemId,
      quantity: stockReturnLines.quantity,
      locationId: stockReturnLines.locationId,
      batchId: stockReturnLines.batchId,
      disposition: stockReturnLines.disposition,
      dispositionDocumentId: stockReturnLines.dispositionDocumentId,
      kind: stockReturns.kind,
      status: stockReturns.status,
      warehouseId: stockReturns.warehouseId,
    })
    .from(stockReturnLines)
    .innerJoin(
      stockReturns,
      and(
        eq(stockReturns.tenantId, stockReturnLines.tenantId),
        eq(stockReturns.organizationId, stockReturnLines.organizationId),
        eq(stockReturns.id, stockReturnLines.stockReturnId),
      ),
    )
    .where(scoped(scope).where(stockReturnLines, eq(stockReturnLines.id, sourceReturnLineId)));
  if (!line) throw notFound('Return line');
  if (
    line.kind !== 'customer' ||
    line.status !== 'received' ||
    line.disposition !== 'return_to_vendor' ||
    line.dispositionDocumentId !== null
  ) {
    throw invalidTransition('This line is not waiting for a return to vendor.');
  }
  const [item] = await tx
    .select({ tracking: catalogItems.tracking })
    .from(catalogItems)
    .where(and(eq(catalogItems.tenantId, scope.tenantId), eq(catalogItems.id, line.itemId)));
  const serialRows = await tx
    .select({ serialId: stockReturnSerials.serialId })
    .from(stockReturnSerials)
    .where(
      and(
        eq(stockReturnSerials.tenantId, scope.tenantId),
        eq(stockReturnSerials.organizationId, scope.organizationId),
        eq(stockReturnSerials.stockReturnLineId, line.id),
      ),
    );
  return {
    line,
    tracking: item?.tracking ?? 'none',
    serialIds: serialRows.map((row) => row.serialId),
  };
}

export function assertReturnLineSerialCount(
  lineNumber: number,
  tracking: string | null,
  quantityText: string,
  serialIds: readonly string[],
): void {
  if (tracking === 'serial') {
    const quantity = new Dec(quantityText);
    const whole = quantity.mod(1).isZero();
    if (!whole || serialIds.length !== Number(quantity.toFixed(0))) {
      throw new UnprocessableEntityException({
        code: 'serials_required',
        message: `Line ${lineNumber}: choose ${quantityText} serial numbers.`,
      });
    }
  } else if (serialIds.length > 0) {
    throw badRequest(`Line ${lineNumber}: this item has no serial numbers.`);
  }
}
