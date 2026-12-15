import type {
  ListStockTransfersQuery,
  StockTransferListItem,
  StockTransferView,
} from '@bos/contracts';
import {
  catalogItems,
  scoped,
  salesUnits,
  stockBatches,
  stockSerials,
  stockTransferLines,
  stockTransferSerials,
  stockTransfers,
  warehouseLocations,
  warehouses,
} from '@bos/db';
import { Dec } from '@bos/money-rules';
import { and, asc, count, desc, eq, ilike, inArray, or, sql, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';

import type { DbTransaction, TxScope } from '../../../platform/db/tx';
import { escapeLike } from '../../customers/customers.normalize';
import { notFound, transferCan } from './stock-transfer.rules';

const fromWh = alias(warehouses, 'from_wh');
const toWh = alias(warehouses, 'to_wh');
const fromLoc = alias(warehouseLocations, 'from_loc');
const toLoc = alias(warehouseLocations, 'to_loc');

export async function loadStockTransferView(
  tx: DbTransaction,
  scope: TxScope,
  id: string,
  opts: { mayMove: boolean },
): Promise<StockTransferView> {
  const [head] = await tx
    .select({
      id: stockTransfers.id,
      number: stockTransfers.number,
      fromWarehouseCode: fromWh.code,
      toWarehouseCode: toWh.code,
      status: stockTransfers.status,
      dispatchedOn: stockTransfers.dispatchedOn,
      receivedOn: stockTransfers.receivedOn,
      fromWarehouseId: stockTransfers.fromWarehouseId,
      toWarehouseId: stockTransfers.toWarehouseId,
      note: stockTransfers.note,
      version: stockTransfers.version,
    })
    .from(stockTransfers)
    .innerJoin(
      fromWh,
      and(
        eq(fromWh.tenantId, stockTransfers.tenantId),
        eq(fromWh.organizationId, stockTransfers.organizationId),
        eq(fromWh.id, stockTransfers.fromWarehouseId),
      ),
    )
    .innerJoin(
      toWh,
      and(
        eq(toWh.tenantId, stockTransfers.tenantId),
        eq(toWh.organizationId, stockTransfers.organizationId),
        eq(toWh.id, stockTransfers.toWarehouseId),
      ),
    )
    .where(scoped(scope).where(stockTransfers, eq(stockTransfers.id, id)));
  if (!head) throw notFound('Transfer');

  const lineRows = await tx
    .select({
      id: stockTransferLines.id,
      lineNo: stockTransferLines.lineNo,
      itemId: stockTransferLines.itemId,
      itemCode: catalogItems.code,
      itemName: catalogItems.name,
      tracking: catalogItems.tracking,
      unitCode: salesUnits.code,
      fromLocationId: stockTransferLines.fromLocationId,
      fromLocationCode: fromLoc.code,
      toLocationId: stockTransferLines.toLocationId,
      toLocationCode: toLoc.code,
      batchId: stockTransferLines.batchId,
      batchNo: stockBatches.batchNo,
      quantity: stockTransferLines.quantity,
    })
    .from(stockTransferLines)
    .innerJoin(
      catalogItems,
      and(
        eq(catalogItems.tenantId, stockTransferLines.tenantId),
        eq(catalogItems.id, stockTransferLines.itemId),
      ),
    )
    .innerJoin(
      salesUnits,
      and(eq(salesUnits.tenantId, catalogItems.tenantId), eq(salesUnits.id, catalogItems.unitId)),
    )
    .innerJoin(
      fromLoc,
      and(
        eq(fromLoc.tenantId, stockTransferLines.tenantId),
        eq(fromLoc.organizationId, stockTransferLines.organizationId),
        eq(fromLoc.id, stockTransferLines.fromLocationId),
      ),
    )
    .leftJoin(
      toLoc,
      and(
        eq(toLoc.tenantId, stockTransferLines.tenantId),
        eq(toLoc.organizationId, stockTransferLines.organizationId),
        eq(toLoc.id, stockTransferLines.toLocationId),
      ),
    )
    .leftJoin(
      stockBatches,
      and(
        eq(stockBatches.tenantId, stockTransferLines.tenantId),
        eq(stockBatches.organizationId, stockTransferLines.organizationId),
        eq(stockBatches.id, stockTransferLines.batchId),
      ),
    )
    .where(
      and(
        eq(stockTransferLines.tenantId, scope.tenantId),
        eq(stockTransferLines.organizationId, scope.organizationId),
        eq(stockTransferLines.stockTransferId, id),
      ),
    )
    .orderBy(asc(stockTransferLines.lineNo));

  const lineIds = lineRows.map((line) => line.id);
  const serialRows =
    lineIds.length === 0
      ? []
      : await tx
          .select({
            lineId: stockTransferSerials.stockTransferLineId,
            id: stockSerials.id,
            serialNo: stockSerials.serialNo,
          })
          .from(stockTransferSerials)
          .innerJoin(
            stockSerials,
            and(
              eq(stockSerials.tenantId, stockTransferSerials.tenantId),
              eq(stockSerials.organizationId, stockTransferSerials.organizationId),
              eq(stockSerials.id, stockTransferSerials.serialId),
            ),
          )
          .where(
            and(
              eq(stockTransferSerials.tenantId, scope.tenantId),
              eq(stockTransferSerials.organizationId, scope.organizationId),
              inArray(stockTransferSerials.stockTransferLineId, lineIds),
            ),
          )
          .orderBy(asc(sql`lower(${stockSerials.serialNo})`));

  const serialsByLine = new Map<string, { id: string; serialNo: string }[]>();
  for (const serial of serialRows) {
    const rows = serialsByLine.get(serial.lineId) ?? [];
    rows.push({ id: serial.id, serialNo: serial.serialNo });
    serialsByLine.set(serial.lineId, rows);
  }

  return {
    ...head,
    lines: lineRows.map((line) => ({
      ...line,
      quantity: new Dec(line.quantity).toFixed(4),
      serials: serialsByLine.get(line.id) ?? [],
    })),
    can: transferCan(head.status, opts.mayMove),
  };
}

export async function listStockTransfers(
  tx: DbTransaction,
  scope: TxScope,
  query: ListStockTransfersQuery,
): Promise<{ rows: StockTransferListItem[]; total: number }> {
  const where: SQL[] = [
    eq(stockTransfers.tenantId, scope.tenantId),
    eq(stockTransfers.organizationId, scope.organizationId),
  ];
  if (query.q) {
    const pattern = `%${escapeLike(query.q)}%`;
    where.push(
      or(
        ilike(stockTransfers.number, pattern),
        ilike(fromWh.code, pattern),
        ilike(toWh.code, pattern),
        ilike(fromWh.name, pattern),
        ilike(toWh.name, pattern),
      )!,
    );
  }
  if (query.status?.length) where.push(inArray(stockTransfers.status, [...query.status]));
  if (query.warehouseId?.length) {
    where.push(
      or(
        inArray(stockTransfers.fromWarehouseId, [...query.warehouseId]),
        inArray(stockTransfers.toWarehouseId, [...query.warehouseId]),
      )!,
    );
  }
  const condition = and(...where)!;
  const lineCount = sql<number>`(
    select count(*)::int
      from app.stock_transfer_lines as transfer_line
     where transfer_line.tenant_id = ${stockTransfers.tenantId}
       and transfer_line.organization_id = ${stockTransfers.organizationId}
       and transfer_line.stock_transfer_id = ${stockTransfers.id}
  )`;
  const base = tx
    .select({
      id: stockTransfers.id,
      number: stockTransfers.number,
      fromWarehouseCode: fromWh.code,
      toWarehouseCode: toWh.code,
      status: stockTransfers.status,
      dispatchedOn: stockTransfers.dispatchedOn,
      receivedOn: stockTransfers.receivedOn,
      lineCount,
    })
    .from(stockTransfers)
    .innerJoin(
      fromWh,
      and(
        eq(fromWh.tenantId, stockTransfers.tenantId),
        eq(fromWh.organizationId, stockTransfers.organizationId),
        eq(fromWh.id, stockTransfers.fromWarehouseId),
      ),
    )
    .innerJoin(
      toWh,
      and(
        eq(toWh.tenantId, stockTransfers.tenantId),
        eq(toWh.organizationId, stockTransfers.organizationId),
        eq(toWh.id, stockTransfers.toWarehouseId),
      ),
    )
    .where(condition);
  const [rows, [totalRow]] = await Promise.all([
    base
      .orderBy(desc(stockTransfers.createdAt), desc(stockTransfers.id))
      .limit(query.limit)
      .offset(query.offset),
    tx
      .select({ total: count() })
      .from(stockTransfers)
      .innerJoin(
        fromWh,
        and(
          eq(fromWh.tenantId, stockTransfers.tenantId),
          eq(fromWh.organizationId, stockTransfers.organizationId),
          eq(fromWh.id, stockTransfers.fromWarehouseId),
        ),
      )
      .innerJoin(
        toWh,
        and(
          eq(toWh.tenantId, stockTransfers.tenantId),
          eq(toWh.organizationId, stockTransfers.organizationId),
          eq(toWh.id, stockTransfers.toWarehouseId),
        ),
      )
      .where(condition),
  ]);
  return { rows, total: totalRow?.total ?? 0 };
}
