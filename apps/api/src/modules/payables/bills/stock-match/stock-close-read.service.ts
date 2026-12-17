import { POSTED_BILL_STATUSES, type StockAdjustmentReasonCode } from '@bos/contracts';
import {
  receiptLines,
  receipts,
  scoped,
  stockAdjustments,
  stockMovements,
  vendorBillLines,
  vendorBills,
} from '@bos/db';
import { Dec } from '@bos/money-rules';
import { Inject, Injectable } from '@nestjs/common';
import { and, asc, eq, inArray, lt, lte, sql } from 'drizzle-orm';

import { DB, type Db, type DbTransaction } from '../../../../platform/db/db.module';
import { READ_ONLY, systemActor, withTx, type TxScope } from '../../../../platform/db/tx';
import { GlStockValuationService } from '../../../gl/stock-valuation/gl-stock-valuation.service';
import { fillLots, lotValueOf, type ReceiptLot } from './stock-match.rules';

export interface StockCloseCheck {
  cutoffDate: string;
  /** Sum of `stock_movements.value_npr` with `occurred_on <= cutoffDate`. */
  stockValueNpr: string;
  /** Adjustments in `draft` or `pending_approval` with `occurred_on <= cutoffDate` or no date yet. */
  unapprovedAdjustments: {
    id: string;
    number: string | null;
    status: 'draft' | 'pending_approval';
    reasonCode: StockAdjustmentReasonCode;
    totalValueNpr: string;
  }[];
  /** One row per stock receipt with a balance other than zero at the cutoff. */
  receiptClearing: {
    receiptId: string;
    receiptNumber: string;
    receivedOn: string;
    receivedValueNpr: string;
    clearedValueNpr: string;
    balanceNpr: string;
  }[];
  receiptClearingTotalNpr: string;
}

@Injectable()
export class StockCloseReadService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly valuation: GlStockValuationService,
  ) {}

  closeCheck(scope: TxScope, cutoffDate: string): Promise<StockCloseCheck> {
    return withTx(
      this.db,
      scope,
      systemActor('stock-close-check'),
      async (tx) => {
        const movementRows = await tx
          .select({ valueNpr: stockMovements.valueNpr })
          .from(stockMovements)
          .where(scoped(scope).where(stockMovements, lte(stockMovements.occurredOn, cutoffDate)));
        const stockValueNpr = movementRows
          .reduce((sum, row) => sum.plus(row.valueNpr), new Dec(0))
          .toFixed(2);

        const adjustmentRows = await tx
          .select({
            id: stockAdjustments.id,
            number: stockAdjustments.number,
            status: stockAdjustments.status,
            reasonCode: stockAdjustments.reasonCode,
            totalValueNpr: stockAdjustments.totalValueNpr,
          })
          .from(stockAdjustments)
          .where(
            scoped(scope).where(
              stockAdjustments,
              and(
                inArray(stockAdjustments.status, ['draft', 'pending_approval']),
                sql`(${stockAdjustments.occurredOn} <= ${cutoffDate} OR ${stockAdjustments.occurredOn} IS NULL)`,
              ),
            ),
          )
          .orderBy(asc(stockAdjustments.createdAt), asc(stockAdjustments.id));
        const unapprovedAdjustments = adjustmentRows.map((row) => ({
          id: row.id,
          number: row.number,
          status: row.status as 'draft' | 'pending_approval',
          reasonCode: row.reasonCode,
          totalValueNpr: row.totalValueNpr,
        }));

        const startDate = await this.valuation.postsFrom(tx, scope);
        if (startDate === null || cutoffDate < startDate) {
          return {
            cutoffDate,
            stockValueNpr,
            unapprovedAdjustments,
            receiptClearing: [],
            receiptClearingTotalNpr: '0.00',
          };
        }

        const forward = await tx
          .select({
            receiptLineId: receiptLines.id,
            poLineId: receiptLines.poLineId,
            receiptId: receipts.id,
            receiptNumber: receipts.number,
            receivedOn: receipts.receivedAt,
            quantity: receiptLines.quantity,
            stockValueNpr: receiptLines.stockValueNpr,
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
              scoped(scope).where(receiptLines),
              sql`${receiptLines.quantity} > 0`,
              eq(receiptLines.stockPosted, true),
              inArray(receipts.status, ['confirmed', 'reversed']),
              lte(receipts.receivedAt, cutoffDate),
            ),
          )
          .orderBy(asc(receipts.receivedAt), asc(receipts.createdAt), asc(receiptLines.lineNo));

        const forwardIds = forward.map((row) => row.receiptLineId);
        const reversals =
          forwardIds.length === 0
            ? []
            : await tx
                .select({
                  reversesReceiptLineId: receiptLines.reversesReceiptLineId,
                  quantity: receiptLines.quantity,
                  stockValueNpr: receiptLines.stockValueNpr,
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
                    scoped(scope).where(receiptLines),
                    inArray(receiptLines.reversesReceiptLineId, forwardIds),
                    eq(receipts.status, 'confirmed'),
                    lte(receipts.receivedAt, cutoffDate),
                  ),
                );
        const reversalByLine = new Map<string, { quantity: Dec; value: Dec }>();
        for (const row of reversals) {
          if (row.reversesReceiptLineId === null) continue;
          const prev = reversalByLine.get(row.reversesReceiptLineId) ?? {
            quantity: new Dec(0),
            value: new Dec(0),
          };
          prev.quantity = prev.quantity.plus(row.quantity);
          prev.value = prev.value.plus(row.stockValueNpr ?? '0');
          reversalByLine.set(row.reversesReceiptLineId, prev);
        }
        interface CloseLot extends ReceiptLot {
          poLineId: string;
          receiptNumber: string;
        }
        const lotsByPoLine = new Map<string, CloseLot[]>();
        for (const row of forward) {
          const reversal = reversalByLine.get(row.receiptLineId);
          const netQuantity = new Dec(row.quantity).plus(reversal?.quantity ?? 0);
          if (!netQuantity.greaterThan(0)) continue;
          const netValueNpr = new Dec(row.stockValueNpr ?? '0').plus(reversal?.value ?? 0);
          const list = lotsByPoLine.get(row.poLineId) ?? [];
          list.push({
            receiptLineId: row.receiptLineId,
            receiptId: row.receiptId,
            receiptNumber: row.receiptNumber,
            receivedOn: row.receivedOn,
            netQuantity: netQuantity.toFixed(4),
            netValueNpr: netValueNpr.toFixed(2),
            poLineId: row.poLineId,
          });
          lotsByPoLine.set(row.poLineId, list);
        }

        interface ReceiptAgg {
          receiptId: string;
          receiptNumber: string;
          receivedOn: string;
          receivedValueNpr: Dec;
          clearedValueNpr: Dec;
        }
        const receiptMap = new Map<string, ReceiptAgg>();
        const addReceipt = (lot: CloseLot, received: Dec, cleared: Dec): void => {
          const prev = receiptMap.get(lot.receiptId) ?? {
            receiptId: lot.receiptId,
            receiptNumber: lot.receiptNumber,
            receivedOn: lot.receivedOn,
            receivedValueNpr: new Dec(0),
            clearedValueNpr: new Dec(0),
          };
          prev.receivedValueNpr = prev.receivedValueNpr.plus(received);
          prev.clearedValueNpr = prev.clearedValueNpr.plus(cleared);
          receiptMap.set(lot.receiptId, prev);
        };

        for (const [poLineId, lots] of lotsByPoLine) {
          const lotIds = lots.map((lot) => lot.receiptLineId);
          const billedBefore = await this.billedQuantityBefore(
            tx,
            scope,
            poLineId,
            lotIds,
            startDate,
          );
          const billedParts = fillLots(lots, new Dec(0), billedBefore).parts;
          const billedQtyByLot = new Map<string, Dec>();
          for (const part of billedParts) {
            billedQtyByLot.set(part.receiptLineId, part.quantity);
          }
          const credits = lots.map((lot) => {
            if (lot.receivedOn >= startDate) return new Dec(lot.netValueNpr);
            const billedQty = billedQtyByLot.get(lot.receiptLineId) ?? new Dec(0);
            return new Dec(lot.netValueNpr).minus(lotValueOf(lot, billedQty));
          });
          const clearedTotal = await this.clearedTotalFor(
            tx,
            scope,
            poLineId,
            lotIds,
            startDate,
            cutoffDate,
          );
          const clearedByLot = lots.map(() => new Dec(0));
          let rest = clearedTotal;
          for (let i = 0; i < lots.length; i += 1) {
            const take = Dec.min(rest, credits[i]!);
            clearedByLot[i] = take;
            rest = rest.minus(take);
          }
          if (rest.greaterThan(0) && lots.length > 0) {
            clearedByLot[lots.length - 1] = clearedByLot[lots.length - 1]!.plus(rest);
          }
          for (let i = 0; i < lots.length; i += 1) {
            addReceipt(lots[i]!, credits[i]!, clearedByLot[i]!);
          }
        }

        const receiptClearing = [...receiptMap.values()]
          .map((row) => ({
            receiptId: row.receiptId,
            receiptNumber: row.receiptNumber,
            receivedOn: row.receivedOn,
            receivedValueNpr: row.receivedValueNpr.toFixed(2),
            clearedValueNpr: row.clearedValueNpr.toFixed(2),
            balanceNpr: row.receivedValueNpr.minus(row.clearedValueNpr).toFixed(2),
          }))
          .filter((row) => !new Dec(row.balanceNpr).isZero())
          .sort(
            (a, b) =>
              (a.receivedOn < b.receivedOn ? -1 : a.receivedOn > b.receivedOn ? 1 : 0) ||
              (a.receiptNumber < b.receiptNumber ? -1 : a.receiptNumber > b.receiptNumber ? 1 : 0),
          );
        const receiptClearingTotalNpr = receiptClearing
          .reduce((sum, row) => sum.plus(row.balanceNpr), new Dec(0))
          .toFixed(2);
        return {
          cutoffDate,
          stockValueNpr,
          unapprovedAdjustments,
          receiptClearing,
          receiptClearingTotalNpr,
        };
      },
      READ_ONLY,
    );
  }

  private async billedQuantityBefore(
    tx: DbTransaction,
    scope: TxScope,
    poLineId: string,
    lotIds: string[],
    dateBefore: string,
  ): Promise<Dec> {
    const lineCond =
      lotIds.length === 0
        ? eq(vendorBillLines.poLineId, poLineId)
        : sql`(${vendorBillLines.poLineId} = ${poLineId} OR (${vendorBillLines.poLineId} IS NULL AND ${vendorBillLines.receiptLineId} IN (${sql.join(
            lotIds.map((id) => sql`${id}::uuid`),
            sql`, `,
          )})))`;
    const rows = await tx
      .select({ quantity: vendorBillLines.quantity })
      .from(vendorBillLines)
      .innerJoin(
        vendorBills,
        and(
          eq(vendorBills.tenantId, vendorBillLines.tenantId),
          eq(vendorBills.organizationId, vendorBillLines.organizationId),
          eq(vendorBills.id, vendorBillLines.vendorBillId),
        ),
      )
      .where(
        and(
          scoped(scope).where(vendorBillLines),
          inArray(vendorBills.status, [...POSTED_BILL_STATUSES]),
          eq(vendorBills.kind, 'bill'),
          lineCond,
          lt(vendorBills.invoiceDate, dateBefore),
        ),
      );
    return rows.reduce((sum, row) => sum.plus(row.quantity), new Dec(0));
  }

  private async clearedTotalFor(
    tx: DbTransaction,
    scope: TxScope,
    poLineId: string,
    lotIds: string[],
    startDate: string,
    cutoffDate: string,
  ): Promise<Dec> {
    const lineCond =
      lotIds.length === 0
        ? eq(vendorBillLines.poLineId, poLineId)
        : sql`(${vendorBillLines.poLineId} = ${poLineId} OR (${vendorBillLines.poLineId} IS NULL AND ${vendorBillLines.receiptLineId} IN (${sql.join(
            lotIds.map((id) => sql`${id}::uuid`),
            sql`, `,
          )})))`;
    const rows = await tx
      .select({ grniClearedNpr: vendorBillLines.grniClearedNpr })
      .from(vendorBillLines)
      .innerJoin(
        vendorBills,
        and(
          eq(vendorBills.tenantId, vendorBillLines.tenantId),
          eq(vendorBills.organizationId, vendorBillLines.organizationId),
          eq(vendorBills.id, vendorBillLines.vendorBillId),
        ),
      )
      .where(
        and(
          scoped(scope).where(vendorBillLines),
          inArray(vendorBills.status, [...POSTED_BILL_STATUSES]),
          eq(vendorBills.kind, 'bill'),
          eq(vendorBillLines.stockMatched, true),
          lineCond,
          sql`${vendorBills.invoiceDate} >= ${startDate}`,
          lte(vendorBills.invoiceDate, cutoffDate),
        ),
      );
    return rows.reduce(
      (sum, row) => (row.grniClearedNpr === null ? sum : sum.plus(row.grniClearedNpr)),
      new Dec(0),
    );
  }
}
