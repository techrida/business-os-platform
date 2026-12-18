import type { StockAdjustmentReasonCode } from '@bos/contracts';
import { scoped, stockAdjustments, stockMovements } from '@bos/db';
import { Dec } from '@bos/money-rules';
import { Inject, Injectable } from '@nestjs/common';
import { and, asc, inArray, lte, sql } from 'drizzle-orm';

import { DB, type Db } from '../../../../platform/db/db.module';
import { READ_ONLY, systemActor, withTx, type TxScope } from '../../../../platform/db/tx';
import { GlStockValuationService } from '../../../gl/stock-valuation/gl-stock-valuation.service';
import {
  loadReceiptLots,
  sumPostedBillLines,
  type ReceiptLotWithMeta,
} from './stock-match.queries';
import { fillLots, lotValueOf } from './stock-match.rules';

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

        const lotsByPoLine = await loadReceiptLots(tx, scope, {
          cutoff: { date: cutoffDate, op: 'lte' },
        });

        interface ReceiptAgg {
          receiptId: string;
          receiptNumber: string;
          receivedOn: string;
          receivedValueNpr: Dec;
          clearedValueNpr: Dec;
        }
        const receiptMap = new Map<string, ReceiptAgg>();
        const addReceipt = (lot: ReceiptLotWithMeta, received: Dec, cleared: Dec): void => {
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
          const billedBefore = await sumPostedBillLines(tx, scope, {
            poLineId,
            lotIds,
            field: 'quantity',
            dateBefore: startDate,
          });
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
          const clearedTotal = await sumPostedBillLines(tx, scope, {
            poLineId,
            lotIds,
            field: 'grniClearedNpr',
            stockMatchedOnly: true,
            dateFrom: startDate,
            dateTo: cutoffDate,
          });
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
}
