// The stock valuation source Finance's switch calls (P7 unit S27; F35). Registered by StockMatchCoreModule, which the
// worker also loads, so the worker's bill loader sees the stock lines. Activation needs the API-only StockMatchService,
// which StockMatchModule binds when the API starts.
import { Injectable } from '@nestjs/common';
import { and, asc, eq } from 'drizzle-orm';

import { scoped, vendorBillLines } from '@bos/db';

import type { Actor, DbTransaction, TxScope } from '../../../../platform/db/tx';
import type { StockValuationSource } from '../../../gl/stock-valuation/stock-valuation.source';

@Injectable()
export class StockMatchValuationSource implements StockValuationSource {
  private activator: Pick<StockValuationSource, 'activate'> | null = null;

  bindActivation(activator: Pick<StockValuationSource, 'activate'>): void {
    if (this.activator !== null) throw new Error('stock activation is already bound');
    this.activator = activator;
  }

  async activate(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    startDate: string,
  ): Promise<{ adjustmentId: string }> {
    if (this.activator === null) {
      throw new Error('stock valuation start runs in the API process only');
    }
    return this.activator.activate(tx, scope, actor, startDate);
  }

  stockBillLineIds(tx: DbTransaction, scope: TxScope, vendorBillId: string): Promise<string[]> {
    return stockLineIdsOf(tx, scope, vendorBillId);
  }
}
/** Ids of a bill's stock lines, in line order. */
export async function stockLineIdsOf(
  tx: DbTransaction,
  scope: TxScope,
  vendorBillId: string,
): Promise<string[]> {
  const rows = await tx
    .select({ id: vendorBillLines.id })
    .from(vendorBillLines)
    .where(
      scoped(scope).where(
        vendorBillLines,
        and(eq(vendorBillLines.vendorBillId, vendorBillId), eq(vendorBillLines.stockMatched, true)),
      ),
    )
    .orderBy(asc(vendorBillLines.lineNo));
  return rows.map((row) => row.id);
}
