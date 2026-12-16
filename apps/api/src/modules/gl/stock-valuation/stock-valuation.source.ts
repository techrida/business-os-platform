// The port Supply's bill matching (S27) implements and registers with GlStockValuationService (P7 unit F35).
import type { Actor, DbTransaction, TxScope } from '../../../platform/db/tx';

export interface StockValuationSource {
  /** Runs Supply's activation entry for the entity on startDate, in the caller's transaction. */
  activate(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    startDate: string,
  ): Promise<{ adjustmentId: string }>;
  /** Ids of the lines of one bill that are stock lines (Supply's stock_matched = true). */
  stockBillLineIds(tx: DbTransaction, scope: TxScope, vendorBillId: string): Promise<string[]>;
}
