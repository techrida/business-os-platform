import type {
  IssueProjectOption,
  ListIssueProjectsQuery,
  ListStockIssuesQuery,
  StockIssueListItem,
  StockIssueView,
} from '@bos/contracts';
import {
  catalogItems,
  departments,
  projects,
  salesUnits,
  stockBatches,
  stockIssueLines,
  stockIssues,
  stockIssueSerials,
  stockSerials,
  warehouseLocations,
  warehouses,
  scoped,
} from '@bos/db';
import { Dec } from '@bos/money-rules';
import { and, asc, count, desc, eq, ilike, inArray, isNotNull, or, sum } from 'drizzle-orm';

import type { DbTransaction, TxScope } from '../../../platform/db/tx';
import { issueCan, notFound, OPEN_PROJECT_STATUSES } from './stock-issue.rules';

function escapeLike(value: string): string {
  return value.replaceAll('\\', '\\\\').replaceAll('%', '\\%').replaceAll('_', '\\_');
}

export async function loadStockIssueView(
  tx: DbTransaction,
  scope: TxScope,
  id: string,
  opts: { showCost: boolean; mayMove: boolean },
): Promise<StockIssueView> {
  const [head] = await tx
    .select({
      id: stockIssues.id,
      number: stockIssues.number,
      purpose: stockIssues.purpose,
      projectId: stockIssues.projectId,
      projectName: projects.name,
      costCenterId: stockIssues.costCenterId,
      departmentId: stockIssues.departmentId,
      departmentName: departments.name,
      warehouseId: stockIssues.warehouseId,
      warehouseCode: warehouses.code,
      status: stockIssues.status,
      occurredOn: stockIssues.occurredOn,
      reversesIssueId: stockIssues.reversesIssueId,
      reason: stockIssues.reason,
      postedAt: stockIssues.postedAt,
      version: stockIssues.version,
    })
    .from(stockIssues)
    .innerJoin(
      departments,
      and(
        eq(departments.tenantId, stockIssues.tenantId),
        eq(departments.organizationId, stockIssues.organizationId),
        eq(departments.id, stockIssues.departmentId),
      ),
    )
    .innerJoin(
      warehouses,
      and(
        eq(warehouses.tenantId, stockIssues.tenantId),
        eq(warehouses.organizationId, stockIssues.organizationId),
        eq(warehouses.id, stockIssues.warehouseId),
      ),
    )
    .leftJoin(
      projects,
      and(
        eq(projects.tenantId, stockIssues.tenantId),
        eq(projects.organizationId, stockIssues.organizationId),
        eq(projects.id, stockIssues.projectId),
      ),
    )
    .where(scoped(scope).where(stockIssues, eq(stockIssues.id, id)));
  if (!head) throw notFound('Issue');

  const reverseNumber = head.reversesIssueId
    ? ((
        await tx
          .select({ number: stockIssues.number })
          .from(stockIssues)
          .where(scoped(scope).where(stockIssues, eq(stockIssues.id, head.reversesIssueId)))
      )[0]?.number ?? null)
    : null;

  const [undoneRow] = await tx
    .select({ id: stockIssues.id })
    .from(stockIssues)
    .where(
      and(
        eq(stockIssues.tenantId, scope.tenantId),
        eq(stockIssues.organizationId, scope.organizationId),
        eq(stockIssues.reversesIssueId, id),
        eq(stockIssues.status, 'posted'),
      ),
    )
    .limit(1);
  const undone = undoneRow !== undefined;

  const lines = await tx
    .select({
      id: stockIssueLines.id,
      lineNo: stockIssueLines.lineNo,
      itemId: stockIssueLines.itemId,
      itemCode: catalogItems.code,
      itemName: catalogItems.name,
      tracking: catalogItems.tracking,
      unitCode: salesUnits.code,
      locationId: stockIssueLines.locationId,
      locationCode: warehouseLocations.code,
      batchId: stockIssueLines.batchId,
      batchNo: stockBatches.batchNo,
      quantity: stockIssueLines.quantity,
      costNpr: stockIssueLines.costNpr,
    })
    .from(stockIssueLines)
    .innerJoin(
      catalogItems,
      and(
        eq(catalogItems.tenantId, stockIssueLines.tenantId),
        eq(catalogItems.id, stockIssueLines.itemId),
      ),
    )
    .innerJoin(
      salesUnits,
      and(eq(salesUnits.tenantId, catalogItems.tenantId), eq(salesUnits.id, catalogItems.unitId)),
    )
    .innerJoin(
      warehouseLocations,
      and(
        eq(warehouseLocations.tenantId, stockIssueLines.tenantId),
        eq(warehouseLocations.organizationId, stockIssueLines.organizationId),
        eq(warehouseLocations.id, stockIssueLines.locationId),
      ),
    )
    .leftJoin(
      stockBatches,
      and(
        eq(stockBatches.tenantId, stockIssueLines.tenantId),
        eq(stockBatches.organizationId, stockIssueLines.organizationId),
        eq(stockBatches.itemId, stockIssueLines.itemId),
        eq(stockBatches.id, stockIssueLines.batchId),
      ),
    )
    .where(
      and(
        eq(stockIssueLines.tenantId, scope.tenantId),
        eq(stockIssueLines.organizationId, scope.organizationId),
        eq(stockIssueLines.stockIssueId, id),
      ),
    )
    .orderBy(asc(stockIssueLines.lineNo));

  const lineIds = lines.map((line) => line.id);
  const serialRows =
    lineIds.length === 0
      ? []
      : await tx
          .select({
            lineId: stockIssueSerials.stockIssueLineId,
            id: stockSerials.id,
            serialNo: stockSerials.serialNo,
          })
          .from(stockIssueSerials)
          .innerJoin(
            stockSerials,
            and(
              eq(stockSerials.tenantId, stockIssueSerials.tenantId),
              eq(stockSerials.organizationId, stockIssueSerials.organizationId),
              eq(stockSerials.id, stockIssueSerials.serialId),
            ),
          )
          .where(
            and(
              eq(stockIssueSerials.tenantId, scope.tenantId),
              eq(stockIssueSerials.organizationId, scope.organizationId),
              inArray(stockIssueSerials.stockIssueLineId, lineIds),
            ),
          )
          .orderBy(asc(stockSerials.serialNo));
  serialRows.sort((a, b) =>
    a.serialNo.localeCompare(b.serialNo, undefined, { sensitivity: 'base' }),
  );

  const reversedRows =
    !undone || lineIds.length === 0
      ? []
      : await tx
          .select({
            lineId: stockIssueLines.reversesIssueLineId,
            quantity: sum(stockIssueLines.quantity),
          })
          .from(stockIssueLines)
          .innerJoin(
            stockIssues,
            and(
              eq(stockIssues.tenantId, stockIssueLines.tenantId),
              eq(stockIssues.organizationId, stockIssueLines.organizationId),
              eq(stockIssues.id, stockIssueLines.stockIssueId),
            ),
          )
          .where(
            and(
              eq(stockIssueLines.tenantId, scope.tenantId),
              eq(stockIssueLines.organizationId, scope.organizationId),
              inArray(stockIssueLines.reversesIssueLineId, lineIds),
              eq(stockIssues.reversesIssueId, id),
              eq(stockIssues.status, 'posted'),
            ),
          )
          .groupBy(stockIssueLines.reversesIssueLineId);
  const reversedByLine = new Map(
    reversedRows.flatMap((row) =>
      row.lineId === null ? [] : [[row.lineId, row.quantity ?? '0'] as const],
    ),
  );
  const serialsByLine = new Map<string, { id: string; serialNo: string }[]>();
  for (const serial of serialRows) {
    const group = serialsByLine.get(serial.lineId) ?? [];
    group.push({ id: serial.id, serialNo: serial.serialNo });
    serialsByLine.set(serial.lineId, group);
  }

  const isReversal = head.reversesIssueId !== null;
  return {
    id: head.id,
    number: head.number,
    purpose: head.purpose,
    projectId: head.projectId,
    projectName: head.projectName,
    departmentName: head.departmentName,
    warehouseCode: head.warehouseCode,
    status: head.status,
    occurredOn: head.occurredOn,
    isReversal,
    reversesIssueId: head.reversesIssueId,
    reversesIssueNumber: reverseNumber,
    costCenterId: head.costCenterId,
    departmentId: head.departmentId,
    warehouseId: head.warehouseId,
    reason: head.reason,
    postedAt: head.postedAt?.toISOString() ?? null,
    version: head.version,
    lines: lines.map((line) => ({
      id: line.id,
      lineNo: line.lineNo,
      itemId: line.itemId,
      itemCode: line.itemCode,
      itemName: line.itemName,
      tracking: line.tracking,
      unitCode: line.unitCode,
      locationId: line.locationId,
      locationCode: line.locationCode,
      batchId: line.batchId,
      batchNo: line.batchNo,
      quantity: new Dec(line.quantity).toFixed(4),
      reversedQuantity: new Dec(reversedByLine.get(line.id) ?? '0').toFixed(4),
      ...(opts.showCost ? { costNpr: line.costNpr } : {}),
      serials: serialsByLine.get(line.id) ?? [],
    })),
    can: issueCan({ status: head.status, isReversal, undone, mayMove: opts.mayMove }),
  };
}

export async function listStockIssues(
  tx: DbTransaction,
  scope: TxScope,
  query: ListStockIssuesQuery,
): Promise<{ rows: StockIssueListItem[]; total: number }> {
  const conditions = [
    eq(stockIssues.tenantId, scope.tenantId),
    eq(stockIssues.organizationId, scope.organizationId),
  ];
  if (query.status?.length) conditions.push(inArray(stockIssues.status, [...query.status]));
  if (query.purpose?.length) conditions.push(inArray(stockIssues.purpose, [...query.purpose]));
  if (query.projectId) conditions.push(eq(stockIssues.projectId, query.projectId));
  if (query.q) {
    const pattern = '%' + escapeLike(query.q) + '%';
    conditions.push(
      or(
        ilike(stockIssues.number, pattern),
        ilike(projects.name, pattern),
        ilike(departments.name, pattern),
      )!,
    );
  }
  const where = and(...conditions);
  const [totalRow] = await tx
    .select({ total: count() })
    .from(stockIssues)
    .innerJoin(
      departments,
      and(
        eq(departments.tenantId, stockIssues.tenantId),
        eq(departments.organizationId, stockIssues.organizationId),
        eq(departments.id, stockIssues.departmentId),
      ),
    )
    .innerJoin(
      warehouses,
      and(
        eq(warehouses.tenantId, stockIssues.tenantId),
        eq(warehouses.organizationId, stockIssues.organizationId),
        eq(warehouses.id, stockIssues.warehouseId),
      ),
    )
    .leftJoin(
      projects,
      and(
        eq(projects.tenantId, stockIssues.tenantId),
        eq(projects.organizationId, stockIssues.organizationId),
        eq(projects.id, stockIssues.projectId),
      ),
    )
    .where(scoped(scope).where(stockIssues, where));

  const rawRows = await tx
    .select({
      id: stockIssues.id,
      number: stockIssues.number,
      purpose: stockIssues.purpose,
      projectId: stockIssues.projectId,
      projectName: projects.name,
      departmentName: departments.name,
      warehouseCode: warehouses.code,
      status: stockIssues.status,
      occurredOn: stockIssues.occurredOn,
      isReversal: isNotNull(stockIssues.reversesIssueId),
    })
    .from(stockIssues)
    .innerJoin(
      departments,
      and(
        eq(departments.tenantId, stockIssues.tenantId),
        eq(departments.organizationId, stockIssues.organizationId),
        eq(departments.id, stockIssues.departmentId),
      ),
    )
    .innerJoin(
      warehouses,
      and(
        eq(warehouses.tenantId, stockIssues.tenantId),
        eq(warehouses.organizationId, stockIssues.organizationId),
        eq(warehouses.id, stockIssues.warehouseId),
      ),
    )
    .leftJoin(
      projects,
      and(
        eq(projects.tenantId, stockIssues.tenantId),
        eq(projects.organizationId, stockIssues.organizationId),
        eq(projects.id, stockIssues.projectId),
      ),
    )
    .where(scoped(scope).where(stockIssues, where))
    .orderBy(desc(stockIssues.createdAt), desc(stockIssues.id))
    .limit(query.limit)
    .offset(query.offset);
  const ids = rawRows.map((row) => row.id);
  const lineCounts =
    ids.length === 0
      ? []
      : await tx
          .select({ id: stockIssueLines.stockIssueId, count: count() })
          .from(stockIssueLines)
          .where(
            and(
              eq(stockIssueLines.tenantId, scope.tenantId),
              eq(stockIssueLines.organizationId, scope.organizationId),
              inArray(stockIssueLines.stockIssueId, ids),
            ),
          )
          .groupBy(stockIssueLines.stockIssueId);
  const countById = new Map(lineCounts.map((row) => [row.id, row.count]));
  const rows: StockIssueListItem[] = rawRows.map((row) => ({
    ...row,
    isReversal: Boolean(row.isReversal),
    lineCount: countById.get(row.id) ?? 0,
  }));
  return { rows, total: totalRow?.total ?? 0 };
}

export async function listIssueProjects(
  tx: DbTransaction,
  scope: TxScope,
  query: ListIssueProjectsQuery,
): Promise<IssueProjectOption[]> {
  const where = [
    eq(projects.tenantId, scope.tenantId),
    eq(projects.organizationId, scope.organizationId),
    inArray(projects.status, [...OPEN_PROJECT_STATUSES]),
  ];
  if (query.q) {
    const pattern = '%' + escapeLike(query.q) + '%';
    where.push(or(ilike(projects.code, pattern), ilike(projects.name, pattern))!);
  }
  const rows = await tx
    .select({
      id: projects.id,
      code: projects.code,
      name: projects.name,
      status: projects.status,
    })
    .from(projects)
    .where(and(...where))
    .orderBy(asc(projects.code))
    .limit(50);
  return rows.sort((a, b) => a.code.localeCompare(b.code, undefined, { sensitivity: 'base' }));
}
