// Reads of stock returns (P7 unit S34): the list and the view the customer return service shares.
import type {
  ListStockReturnsQuery,
  StockReturnListItem,
  StockReturnLineView,
  StockReturnView,
} from '@bos/contracts';
import {
  catalogItems,
  customers,
  deliveryOrders,
  purchaseOrders,
  salesUnits,
  scoped,
  stockAdjustments,
  stockBatches,
  stockReturnLines,
  stockReturnSerials,
  stockReturns,
  stockSerials,
  vendors,
  warehouseLocations,
} from '@bos/db';
import { Dec } from '@bos/money-rules';
import { Inject, Injectable } from '@nestjs/common';
import { and, asc, count, desc, eq, ilike, inArray, or, sql, type SQL } from 'drizzle-orm';

import { can } from '../../../platform/authz/can';
import { DB, type Db } from '../../../platform/db/db.module';
import { READ_ONLY, withTx, type DbTransaction, type TxScope } from '../../../platform/db/tx';
import { escapeLike } from '../../customers/customers.normalize';
import { customerReturnCan, notFound, type LineDecisionState } from './stock-return.rules';
import { StockReturnsCaller } from './stock-returns.caller';

export interface ReturnViewOpts {
  showCost: boolean;
  manage: boolean;
  move: boolean;
}

@Injectable()
export class StockReturnsReadService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: StockReturnsCaller,
  ) {}

  async list(
    query: ListStockReturnsQuery,
  ): Promise<{ rows: StockReturnListItem[]; total: number }> {
    const { scope, actor } = this.caller.current();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const filters: SQL[] = [];
        if (query.kind?.length) filters.push(inArray(stockReturns.kind, query.kind));
        if (query.status?.length) filters.push(inArray(stockReturns.status, query.status));
        if (query.deliveryOrderId !== undefined)
          filters.push(eq(stockReturns.deliveryOrderId, query.deliveryOrderId));
        if (query.purchaseOrderId !== undefined)
          filters.push(eq(stockReturns.purchaseOrderId, query.purchaseOrderId));
        if (query.q !== undefined && query.q !== '') {
          const pattern = `%${escapeLike(query.q)}%`;
          filters.push(
            or(
              ilike(stockReturns.number, pattern),
              ilike(deliveryOrders.number, pattern),
              ilike(purchaseOrders.number, pattern),
            )!,
          );
        }
        const whereExpr = filters.length ? and(...filters) : undefined;
        const lineCount = sql<number>`(select count(*)::int from app.stock_return_lines l
          where l.tenant_id = ${stockReturns.tenantId}
            and l.organization_id = ${stockReturns.organizationId}
            and l.stock_return_id = ${stockReturns.id})`;

        const selectHead = {
          id: stockReturns.id,
          number: stockReturns.number,
          kind: stockReturns.kind,
          partyId: stockReturns.partyId,
          status: stockReturns.status,
          reason: stockReturns.reason,
          createdAt: stockReturns.createdAt,
          customerName: customers.legalName,
          vendorName: vendors.legalName,
          deliveryNumber: deliveryOrders.number,
          purchaseNumber: purchaseOrders.number,
          lineCount,
        };
        const rows = await tx
          .select(selectHead)
          .from(stockReturns)
          .leftJoin(
            deliveryOrders,
            and(
              eq(deliveryOrders.tenantId, stockReturns.tenantId),
              eq(deliveryOrders.organizationId, stockReturns.organizationId),
              eq(deliveryOrders.id, stockReturns.deliveryOrderId),
            ),
          )
          .leftJoin(
            purchaseOrders,
            and(
              eq(purchaseOrders.tenantId, stockReturns.tenantId),
              eq(purchaseOrders.organizationId, stockReturns.organizationId),
              eq(purchaseOrders.id, stockReturns.purchaseOrderId),
            ),
          )
          .leftJoin(
            customers,
            and(
              eq(customers.tenantId, stockReturns.tenantId),
              eq(customers.id, stockReturns.partyId),
            ),
          )
          .leftJoin(
            vendors,
            and(eq(vendors.tenantId, stockReturns.tenantId), eq(vendors.id, stockReturns.partyId)),
          )
          .where(scoped(scope).where(stockReturns, whereExpr))
          .orderBy(desc(stockReturns.createdAt), desc(stockReturns.id))
          .limit(query.limit)
          .offset(query.offset);
        const [totalRow] = await tx
          .select({ total: count() })
          .from(stockReturns)
          .leftJoin(
            deliveryOrders,
            and(
              eq(deliveryOrders.tenantId, stockReturns.tenantId),
              eq(deliveryOrders.organizationId, stockReturns.organizationId),
              eq(deliveryOrders.id, stockReturns.deliveryOrderId),
            ),
          )
          .leftJoin(
            purchaseOrders,
            and(
              eq(purchaseOrders.tenantId, stockReturns.tenantId),
              eq(purchaseOrders.organizationId, stockReturns.organizationId),
              eq(purchaseOrders.id, stockReturns.purchaseOrderId),
            ),
          )
          .where(scoped(scope).where(stockReturns, whereExpr));
        return {
          rows: rows.map((r) => ({
            id: r.id,
            number: r.number,
            kind: r.kind,
            partyId: r.partyId,
            partyName: r.customerName ?? r.vendorName ?? '',
            sourceNumber: r.deliveryNumber ?? r.purchaseNumber ?? '',
            status: r.status,
            reason: r.reason,
            createdAt: r.createdAt.toISOString(),
            lineCount: Number(r.lineCount),
          })),
          total: Number(totalRow?.total ?? 0),
        };
      },
      READ_ONLY,
    );
  }

  async get(id: string): Promise<StockReturnView> {
    const { scope, actor } = this.caller.current();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => await this.view(tx, scope, id, this.opts()),
      READ_ONLY,
    );
  }

  /** Used by CustomerReturnsService inside its own transaction. */
  async view(
    tx: DbTransaction,
    scope: TxScope,
    id: string,
    opts: ReturnViewOpts,
  ): Promise<StockReturnView> {
    const s = scoped(scope);
    const [head] = await tx
      .select({
        id: stockReturns.id,
        number: stockReturns.number,
        kind: stockReturns.kind,
        partyId: stockReturns.partyId,
        status: stockReturns.status,
        reason: stockReturns.reason,
        createdAt: stockReturns.createdAt,
        deliveryOrderId: stockReturns.deliveryOrderId,
        purchaseOrderId: stockReturns.purchaseOrderId,
        warehouseId: stockReturns.warehouseId,
        creditDocumentId: stockReturns.creditDocumentId,
        replacementReceiptId: stockReturns.replacementReceiptId,
        receivedOn: stockReturns.receivedOn,
        dispatchedOn: stockReturns.dispatchedOn,
        cancelReason: stockReturns.cancelReason,
        version: stockReturns.version,
        customerName: customers.legalName,
        vendorName: vendors.legalName,
        deliveryNumber: deliveryOrders.number,
        purchaseNumber: purchaseOrders.number,
      })
      .from(stockReturns)
      .leftJoin(
        deliveryOrders,
        and(
          eq(deliveryOrders.tenantId, stockReturns.tenantId),
          eq(deliveryOrders.organizationId, stockReturns.organizationId),
          eq(deliveryOrders.id, stockReturns.deliveryOrderId),
        ),
      )
      .leftJoin(
        purchaseOrders,
        and(
          eq(purchaseOrders.tenantId, stockReturns.tenantId),
          eq(purchaseOrders.organizationId, stockReturns.organizationId),
          eq(purchaseOrders.id, stockReturns.purchaseOrderId),
        ),
      )
      .leftJoin(
        customers,
        and(eq(customers.tenantId, stockReturns.tenantId), eq(customers.id, stockReturns.partyId)),
      )
      .leftJoin(
        vendors,
        and(eq(vendors.tenantId, stockReturns.tenantId), eq(vendors.id, stockReturns.partyId)),
      )
      .where(s.where(stockReturns, eq(stockReturns.id, id)));
    if (!head) throw notFound('Return');

    const lineRows = await tx
      .select({
        id: stockReturnLines.id,
        lineNo: stockReturnLines.lineNo,
        deliveryOrderLineId: stockReturnLines.deliveryOrderLineId,
        receiptLineId: stockReturnLines.receiptLineId,
        itemId: stockReturnLines.itemId,
        itemCode: catalogItems.code,
        itemName: catalogItems.name,
        tracking: catalogItems.tracking,
        unitCode: salesUnits.code,
        quantity: stockReturnLines.quantity,
        locationId: stockReturnLines.locationId,
        locationCode: warehouseLocations.code,
        batchNo: stockBatches.batchNo,
        disposition: stockReturnLines.disposition,
        dispositionDocumentId: stockReturnLines.dispositionDocumentId,
        dispositionAt: stockReturnLines.dispositionAt,
        valueNpr: stockReturnLines.valueNpr,
        billedValueNpr: stockReturnLines.billedValueNpr,
        unbilledValueNpr: stockReturnLines.unbilledValueNpr,
        adjustmentStatus: stockAdjustments.status,
      })
      .from(stockReturnLines)
      .innerJoin(
        catalogItems,
        and(
          eq(catalogItems.tenantId, stockReturnLines.tenantId),
          eq(catalogItems.id, stockReturnLines.itemId),
        ),
      )
      .innerJoin(
        salesUnits,
        and(eq(salesUnits.tenantId, catalogItems.tenantId), eq(salesUnits.id, catalogItems.unitId)),
      )
      .leftJoin(
        warehouseLocations,
        and(
          eq(warehouseLocations.tenantId, stockReturnLines.tenantId),
          eq(warehouseLocations.organizationId, stockReturnLines.organizationId),
          eq(warehouseLocations.id, stockReturnLines.locationId),
        ),
      )
      .leftJoin(
        stockBatches,
        and(
          eq(stockBatches.tenantId, stockReturnLines.tenantId),
          eq(stockBatches.organizationId, stockReturnLines.organizationId),
          eq(stockBatches.id, stockReturnLines.batchId),
        ),
      )
      .leftJoin(
        stockAdjustments,
        and(
          eq(stockAdjustments.tenantId, stockReturnLines.tenantId),
          eq(stockAdjustments.organizationId, stockReturnLines.organizationId),
          eq(stockAdjustments.id, stockReturnLines.dispositionDocumentId),
          sql`${stockReturnLines.disposition} = 'scrap'`,
        ),
      )
      .where(s.where(stockReturnLines, eq(stockReturnLines.stockReturnId, id)))
      .orderBy(asc(stockReturnLines.lineNo));

    const lineIds = lineRows.map((l) => l.id);
    const serialRows =
      lineIds.length === 0
        ? []
        : await tx
            .select({
              lineId: stockReturnSerials.stockReturnLineId,
              id: stockSerials.id,
              serialNo: stockSerials.serialNo,
            })
            .from(stockReturnSerials)
            .innerJoin(
              stockSerials,
              and(
                eq(stockSerials.tenantId, stockReturnSerials.tenantId),
                eq(stockSerials.organizationId, stockReturnSerials.organizationId),
                eq(stockSerials.id, stockReturnSerials.serialId),
              ),
            )
            .where(
              s.where(stockReturnSerials, inArray(stockReturnSerials.stockReturnLineId, lineIds)),
            )
            .orderBy(asc(sql`lower(${stockSerials.serialNo})`), asc(stockSerials.id));
    const serialsByLine = new Map<string, { id: string; serialNo: string }[]>();
    for (const row of serialRows) {
      const list = serialsByLine.get(row.lineId) ?? [];
      list.push({ id: row.id, serialNo: row.serialNo });
      serialsByLine.set(row.lineId, list);
    }

    const lines: StockReturnLineView[] = lineRows.map((l) => ({
      id: l.id,
      lineNo: l.lineNo,
      deliveryOrderLineId: l.deliveryOrderLineId,
      receiptLineId: l.receiptLineId,
      itemId: l.itemId,
      itemCode: l.itemCode,
      itemName: l.itemName,
      tracking: l.tracking,
      unitCode: l.unitCode,
      quantity: new Dec(l.quantity).toFixed(4),
      locationId: l.locationId,
      locationCode: l.locationCode,
      batchNo: l.batchNo,
      disposition: l.disposition,
      dispositionDocumentId: l.dispositionDocumentId,
      ...(opts.showCost
        ? {
            valueNpr: l.valueNpr === null ? null : new Dec(l.valueNpr).toFixed(2),
            billedValueNpr: l.billedValueNpr === null ? null : new Dec(l.billedValueNpr).toFixed(2),
            unbilledValueNpr:
              l.unbilledValueNpr === null ? null : new Dec(l.unbilledValueNpr).toFixed(2),
          }
        : {}),
      serials: serialsByLine.get(l.id) ?? [],
    }));

    const billedTotal = lineRows.reduce(
      (sum, l) => (l.billedValueNpr === null ? sum : sum.plus(new Dec(l.billedValueNpr))),
      new Dec(0),
    );
    const creditPending =
      (head.kind === 'customer' &&
        !['draft', 'cancelled'].includes(head.status) &&
        head.creditDocumentId === null) ||
      (head.kind === 'vendor' &&
        head.status === 'dispatched' &&
        head.creditDocumentId === null &&
        billedTotal.gt(0));

    const decisions: LineDecisionState[] = lineRows.map((l) => ({
      disposition: l.disposition,
      dispositionDocumentId: l.dispositionDocumentId,
      dispositionAt: l.dispositionAt,
      adjustmentStatus: l.adjustmentStatus ?? null,
    }));
    const can = customerReturnCan(
      { kind: head.kind, status: head.status, creditDocumentId: head.creditDocumentId },
      decisions,
      { manage: opts.manage, move: opts.move },
    );

    return {
      id: head.id,
      number: head.number,
      kind: head.kind,
      partyId: head.partyId,
      partyName: head.customerName ?? head.vendorName ?? '',
      sourceNumber: head.deliveryNumber ?? head.purchaseNumber ?? '',
      status: head.status,
      reason: head.reason,
      createdAt: head.createdAt.toISOString(),
      deliveryOrderId: head.deliveryOrderId,
      purchaseOrderId: head.purchaseOrderId,
      warehouseId: head.warehouseId,
      creditDocumentId: head.creditDocumentId,
      creditPending,
      replacementReceiptId: head.replacementReceiptId,
      receivedOn: head.receivedOn,
      dispatchedOn: head.dispatchedOn,
      cancelReason: head.cancelReason,
      version: head.version,
      lines,
      can,
    };
  }

  opts(): ReturnViewOpts {
    const { principal } = this.caller.current();
    return {
      showCost: can(principal, 'inventory.cost.read').allowed,
      manage: can(principal, 'inventory.return.manage').allowed,
      move: can(principal, 'inventory.stock.move').allowed,
    };
  }
}
