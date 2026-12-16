// Source read for the New vendor return page (P7 unit S35).
import {
  VendorReturnSourceSchema,
  type VendorReturnSource,
  type VendorReturnSourceLine,
  type VendorReturnSourceQuery,
} from '@bos/contracts';
import {
  catalogItems,
  purchaseOrderLines,
  purchaseOrders,
  receiptLineBatches,
  receiptLines,
  receipts,
  salesUnits,
  scoped,
  stockBalances,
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
import { and, asc, desc, eq, inArray, isNotNull, isNull, ne, sql } from 'drizzle-orm';

import { DB, type Db } from '../../../../platform/db/db.module';
import { READ_ONLY, withTx, type DbTransaction, type TxScope } from '../../../../platform/db/tx';
import { invalidTransition, notFound } from '../stock-return.rules';
import { StockReturnsCaller } from '../stock-returns.caller';

const BREAKDOWN =
  'Goods can be returned to the vendor only from a confirmed goods receipt.';
const UNMATCHED =
  'These goods cannot be matched to one receipt. Open the return from the receipt.';

interface ReceiptHead {
  id: string;
  number: string;
  purchaseOrderId: string;
  purchaseOrderNumber: string;
  vendorId: string;
  vendorName: string;
  warehouseId: string | null;
  kind: string;
  status: string;
  reversesReceiptId: string | null;
}

interface CustomerLineRestriction {
  locationId: string | null;
  batchId: string | null;
  quantity: string;
  serialIds: string[];
}

@Injectable()
export class VendorReturnSourceService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: StockReturnsCaller,
  ) {}

  async source(query: VendorReturnSourceQuery): Promise<VendorReturnSource> {
    const { scope, actor } = this.caller.current();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => await this.readSource(tx, scope, query),
      READ_ONLY,
    );
  }

  private async readSource(
    tx: DbTransaction,
    scope: TxScope,
    query: VendorReturnSourceQuery,
  ): Promise<VendorReturnSource> {
    if (query.receiptId !== undefined) {
      const head = await this.receiptHead(tx, scope, query.receiptId);
      if (!head) throw notFound('Receipt');
      this.assertReceiptReturnable(head);
      const lines = await this.receiptSourceLines(tx, scope, head, null, null);
      return VendorReturnSourceSchema.parse({
        receiptId: head.id,
        receiptNumber: head.number,
        purchaseOrderId: head.purchaseOrderId,
        purchaseOrderNumber: head.purchaseOrderNumber,
        vendorId: head.vendorId,
        vendorName: head.vendorName,
        warehouseId: head.warehouseId!,
        sourceReturnLineId: null,
        lines,
      });
    }

    const sourceReturnLineId = query.returnLineId!;
    const [customerLine] = await tx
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
    if (!customerLine) throw notFound('Return line');
    if (
      customerLine.kind !== 'customer' ||
      customerLine.status !== 'received' ||
      customerLine.disposition !== 'return_to_vendor' ||
      customerLine.dispositionDocumentId !== null
    ) {
      throw invalidTransition('This line is not waiting for a return to vendor.');
    }

    const [item] = await tx
      .select({ tracking: catalogItems.tracking })
      .from(catalogItems)
      .where(
        and(
          eq(catalogItems.tenantId, scope.tenantId),
          eq(catalogItems.id, customerLine.itemId),
        ),
      );
    const tracking = item?.tracking ?? 'none';

    const customerSerials = await tx
      .select({ serialId: stockReturnSerials.serialId })
      .from(stockReturnSerials)
      .where(
        and(
          eq(stockReturnSerials.tenantId, scope.tenantId),
          eq(stockReturnSerials.organizationId, scope.organizationId),
          eq(stockReturnSerials.stockReturnLineId, customerLine.id),
        ),
      );
    const customerSerialIds = customerSerials.map((s) => s.serialId);

    let receiptLineId: string | null = null;
    if (tracking === 'serial') {
      const rows =
        customerSerialIds.length === 0
          ? []
          : await tx
              .select({ receiptLineId: stockSerials.receiptLineId })
              .from(stockSerials)
              .where(
                and(
                  eq(stockSerials.tenantId, scope.tenantId),
                  eq(stockSerials.organizationId, scope.organizationId),
                  inArray(stockSerials.id, customerSerialIds),
                  isNotNull(stockSerials.receiptLineId),
                ),
              );
      const distinct = [...new Set(rows.flatMap((r) => (r.receiptLineId ? [r.receiptLineId] : [])))];
      if (distinct.length !== 1) throw invalidTransition(UNMATCHED);
      receiptLineId = distinct[0]!;
    } else {
      const [newest] = await tx
        .select({ id: receiptLines.id })
        .from(receiptLines)
        .innerJoin(
          receipts,
          and(
            eq(receipts.tenantId, receiptLines.tenantId),
            eq(receipts.organizationId, receiptLines.organizationId),
            eq(receipts.id, receiptLines.receiptId),
          ),
        )
        .innerJoin(
          purchaseOrderLines,
          and(
            eq(purchaseOrderLines.tenantId, receiptLines.tenantId),
            eq(purchaseOrderLines.organizationId, receiptLines.organizationId),
            eq(purchaseOrderLines.id, receiptLines.poLineId),
          ),
        )
        .where(
          scoped(scope).where(
            receiptLines,
            and(
              eq(purchaseOrderLines.itemId, customerLine.itemId),
              eq(receiptLines.stockPosted, true),
              eq(receipts.kind, 'goods'),
              eq(receipts.status, 'confirmed'),
              isNull(receipts.reversesReceiptId),
              eq(receipts.warehouseId, customerLine.warehouseId),
            ),
          ),
        )
        .orderBy(desc(receipts.receivedAt), desc(receiptLines.id))
        .limit(1);
      if (!newest) throw invalidTransition(UNMATCHED);
      receiptLineId = newest.id;
    }

    const [receiptRow] = await tx
      .select({ receiptId: receiptLines.receiptId })
      .from(receiptLines)
      .where(scoped(scope).where(receiptLines, eq(receiptLines.id, receiptLineId)));
    if (!receiptRow) throw invalidTransition(UNMATCHED);
    const head = await this.receiptHead(tx, scope, receiptRow.receiptId);
    if (!head) throw notFound('Receipt');
    this.assertReceiptReturnable(head);

    const restriction: CustomerLineRestriction = {
      locationId: customerLine.locationId,
      batchId: customerLine.batchId,
      quantity: new Dec(customerLine.quantity).toFixed(4),
      serialIds: customerSerialIds,
    };
    const lines = await this.receiptSourceLines(
      tx,
      scope,
      head,
      receiptLineId,
      restriction,
    );
    return VendorReturnSourceSchema.parse({
      receiptId: head.id,
      receiptNumber: head.number,
      purchaseOrderId: head.purchaseOrderId,
      purchaseOrderNumber: head.purchaseOrderNumber,
      vendorId: head.vendorId,
      vendorName: head.vendorName,
      warehouseId: head.warehouseId!,
      sourceReturnLineId,
      lines,
    });
  }

  private assertReceiptReturnable(head: ReceiptHead): void {
    if (
      head.kind !== 'goods' ||
      head.status !== 'confirmed' ||
      head.reversesReceiptId !== null ||
      head.warehouseId === null
    ) {
      throw invalidTransition(BREAKDOWN);
    }
  }

  private async receiptHead(
    tx: DbTransaction,
    scope: TxScope,
    receiptId: string,
  ): Promise<ReceiptHead | undefined> {
    const [head] = await tx
      .select({
        id: receipts.id,
        number: receipts.number,
        purchaseOrderId: receipts.purchaseOrderId,
        purchaseOrderNumber: purchaseOrders.number,
        vendorId: purchaseOrders.vendorId,
        vendorName: vendors.legalName,
        warehouseId: receipts.warehouseId,
        kind: receipts.kind,
        status: receipts.status,
        reversesReceiptId: receipts.reversesReceiptId,
      })
      .from(receipts)
      .innerJoin(
        purchaseOrders,
        and(
          eq(purchaseOrders.tenantId, receipts.tenantId),
          eq(purchaseOrders.organizationId, receipts.organizationId),
          eq(purchaseOrders.id, receipts.purchaseOrderId),
        ),
      )
      .innerJoin(
        vendors,
        and(eq(vendors.tenantId, receipts.tenantId), eq(vendors.id, purchaseOrders.vendorId)),
      )
      .where(scoped(scope).where(receipts, eq(receipts.id, receiptId)))
      .limit(1);
    return head;
  }

  private async receiptSourceLines(
    tx: DbTransaction,
    scope: TxScope,
    head: ReceiptHead,
    onlyReceiptLineId: string | null,
    restriction: CustomerLineRestriction | null,
  ): Promise<VendorReturnSourceLine[]> {
    const lineRows = await tx
      .select({
        receiptLineId: receiptLines.id,
        lineNo: receiptLines.lineNo,
        itemId: catalogItems.id,
        itemCode: catalogItems.code,
        itemName: catalogItems.name,
        tracking: catalogItems.tracking,
        unitCode: salesUnits.code,
        receivedQuantity: receiptLines.quantity,
      })
      .from(receiptLines)
      .innerJoin(
        purchaseOrderLines,
        and(
          eq(purchaseOrderLines.tenantId, receiptLines.tenantId),
          eq(purchaseOrderLines.organizationId, receiptLines.organizationId),
          eq(purchaseOrderLines.id, receiptLines.poLineId),
        ),
      )
      .innerJoin(
        catalogItems,
        and(
          eq(catalogItems.tenantId, receiptLines.tenantId),
          eq(catalogItems.id, purchaseOrderLines.itemId),
        ),
      )
      .innerJoin(
        salesUnits,
        and(
          eq(salesUnits.tenantId, catalogItems.tenantId),
          eq(salesUnits.id, catalogItems.unitId),
        ),
      )
      .where(
        scoped(scope).where(
          receiptLines,
          and(
            eq(receiptLines.receiptId, head.id),
            eq(receiptLines.stockPosted, true),
            eq(catalogItems.itemType, 'stock'),
            ...(onlyReceiptLineId === null ? [] : [eq(receiptLines.id, onlyReceiptLineId)]),
          ),
        ),
      )
      .orderBy(asc(receiptLines.lineNo));
    if (lineRows.length === 0) return [];

    const onOpen = await this.liveVendorReturned(
      tx,
      scope,
      lineRows.map((l) => l.receiptLineId),
    );

    const result: VendorReturnSourceLine[] = [];
    for (const row of lineRows) {
      const received = new Dec(row.receivedQuantity);
      const open = new Dec(onOpen.get(row.receiptLineId) ?? '0');
      const returnable = Dec.max(new Dec(0), received.minus(open)).toFixed(4);

      let batchNos: string[] = [];
      if (row.tracking === 'batch') {
        const batches = await tx
          .select({ batchNo: receiptLineBatches.batchNo })
          .from(receiptLineBatches)
          .where(
            scoped(scope).where(
              receiptLineBatches,
              eq(receiptLineBatches.receiptLineId, row.receiptLineId),
            ),
          );
        batchNos = batches.map((b) => b.batchNo);
      }

      const placeConditions = [
        eq(stockBalances.tenantId, scope.tenantId),
        eq(stockBalances.organizationId, scope.organizationId),
        eq(stockBalances.itemId, row.itemId),
        eq(stockBalances.warehouseId, head.warehouseId!),
        eq(warehouseLocations.status, 'active'),
        inArray(warehouseLocations.kind, ['storage', 'quarantine']),
        sql`${stockBalances.quantity} - ${stockBalances.reserved} > 0`,
        row.tracking === 'batch'
          ? batchNos.length === 0
            ? sql`false`
            : inArray(stockBatches.batchNo, batchNos)
          : isNull(stockBalances.batchId),
      ];
      if (restriction !== null) {
        placeConditions.push(
          restriction.locationId === null
            ? sql`false`
            : eq(stockBalances.locationId, restriction.locationId),
        );
        placeConditions.push(
          restriction.batchId === null
            ? isNull(stockBalances.batchId)
            : eq(stockBalances.batchId, restriction.batchId),
        );
      }
      const placeRows = await tx
        .select({
          locationId: warehouseLocations.id,
          locationCode: warehouseLocations.code,
          locationKind: warehouseLocations.kind,
          batchId: stockBalances.batchId,
          batchNo: stockBatches.batchNo,
          quantity: stockBalances.quantity,
          reserved: stockBalances.reserved,
        })
        .from(stockBalances)
        .innerJoin(
          warehouseLocations,
          and(
            eq(warehouseLocations.tenantId, stockBalances.tenantId),
            eq(warehouseLocations.organizationId, stockBalances.organizationId),
            eq(warehouseLocations.id, stockBalances.locationId),
          ),
        )
        .leftJoin(
          stockBatches,
          and(
            eq(stockBatches.tenantId, stockBalances.tenantId),
            eq(stockBatches.organizationId, stockBalances.organizationId),
            eq(stockBatches.id, stockBalances.batchId),
          ),
        )
        .where(and(...placeConditions))
        .orderBy(
          sql`case when ${warehouseLocations.kind} = 'storage' then 0 else 1 end`,
          asc(warehouseLocations.code),
          asc(stockBatches.batchNo),
        );
      const places = placeRows.map((p) => {
        const available = new Dec(p.quantity).minus(new Dec(p.reserved));
        return {
          locationId: p.locationId,
          locationCode: p.locationCode,
          locationKind:
            p.locationKind === 'quarantine'
              ? ('quarantine' as const)
              : ('storage' as const),
          batchId: p.batchId,
          batchNo: p.batchNo,
          available:
            restriction === null
              ? available.toFixed(4)
              : Dec.min(available, new Dec(restriction.quantity))
                  .toFixed(4),
        };
      });

      const serialRows = await tx
        .select({
          id: stockSerials.id,
          serialNo: stockSerials.serialNo,
          locationId: stockSerials.locationId,
        })
        .from(stockSerials)
        .where(
          and(
            eq(stockSerials.tenantId, scope.tenantId),
            eq(stockSerials.organizationId, scope.organizationId),
            eq(stockSerials.receiptLineId, row.receiptLineId),
            inArray(stockSerials.status, ['in_stock', 'quarantine']),
            ...(restriction === null
              ? []
              : [
                  restriction.serialIds.length === 0
                    ? sql`false`
                    : inArray(stockSerials.id, restriction.serialIds),
                ]),
          ),
        )
        .orderBy(asc(sql`lower(${stockSerials.serialNo})`), asc(stockSerials.id));
      const liveSerials = await this.liveVendorReturnedSerials(
        tx,
        scope,
        serialRows.map((s) => s.id),
      );
      const serials = serialRows
        .filter((s) => !liveSerials.has(s.id))
        .map((s) => ({ id: s.id, serialNo: s.serialNo, locationId: s.locationId! }));

      result.push({
        receiptLineId: row.receiptLineId,
        lineNo: row.lineNo,
        itemId: row.itemId,
        itemCode: row.itemCode,
        itemName: row.itemName,
        tracking: row.tracking,
        unitCode: row.unitCode,
        receivedQuantity: received.toFixed(4),
        onOpenReturns: open.toFixed(4),
        returnable,
        places,
        serials,
      });
    }
    return result;
  }

  /** Quantity of these receipt lines on vendor returns that are not cancelled. */
  private async liveVendorReturned(
    tx: DbTransaction,
    scope: TxScope,
    receiptLineIds: readonly string[],
  ): Promise<Map<string, string>> {
    if (receiptLineIds.length === 0) return new Map();
    const rows = await tx
      .select({
        receiptLineId: stockReturnLines.receiptLineId,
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
          inArray(stockReturnLines.receiptLineId, [...receiptLineIds]),
          eq(stockReturns.kind, 'vendor'),
          ne(stockReturns.status, 'cancelled'),
        ),
      )
      .groupBy(stockReturnLines.receiptLineId);
    return new Map(
      rows.flatMap((r) =>
        r.receiptLineId === null || r.total === null
          ? []
          : [[r.receiptLineId, r.total] as const],
      ),
    );
  }

  private async liveVendorReturnedSerials(
    tx: DbTransaction,
    scope: TxScope,
    serialIds: readonly string[],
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
          eq(stockReturns.kind, 'vendor'),
          ne(stockReturns.status, 'cancelled'),
        ),
      );
    return new Set(rows.map((r) => r.serialId));
  }
}
