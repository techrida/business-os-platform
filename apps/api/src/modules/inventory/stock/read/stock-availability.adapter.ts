// The real StockAvailabilityPort (P7 unit S23): sums stock_balances over storage locations, per item.
import { stockBalances, warehouseLocations } from '@bos/db';
import { Dec } from '@bos/money-rules';
import { Inject, Injectable } from '@nestjs/common';
import { and, eq, inArray, sql, type SQL } from 'drizzle-orm';

import { DB, type Db } from '../../../../platform/db/db.module';
import {
  READ_ONLY,
  systemActor,
  withTx,
  type DbTransaction,
  type TxScope,
} from '../../../../platform/db/tx';
import type { ItemAvailability, StockAvailabilityPort } from '../../ports/stock-availability.port';

@Injectable()
export class StockAvailabilityAdapter implements StockAvailabilityPort {
  constructor(@Inject(DB) private readonly db: Db) {}

  async forItems(
    scope: TxScope,
    itemIds: readonly string[],
    warehouseId?: string,
    tx?: DbTransaction,
  ): Promise<ItemAvailability[]> {
    if (itemIds.length === 0) return [];
    const where: SQL[] = [
      eq(stockBalances.tenantId, scope.tenantId),
      eq(stockBalances.organizationId, scope.organizationId),
      inArray(stockBalances.itemId, [...new Set(itemIds)]),
      eq(warehouseLocations.kind, 'storage'),
    ];
    if (warehouseId !== undefined) where.push(eq(stockBalances.warehouseId, warehouseId));

    const read = async (reader: DbTransaction) =>
      await reader
        .select({
          itemId: stockBalances.itemId,
          onHand: sql<string>`sum(${stockBalances.quantity})`,
          reserved: sql<string>`sum(${stockBalances.reserved})`,
        })
        .from(stockBalances)
        .innerJoin(
          warehouseLocations,
          and(
            eq(warehouseLocations.tenantId, scope.tenantId),
            eq(warehouseLocations.organizationId, scope.organizationId),
            eq(warehouseLocations.id, stockBalances.locationId),
          ),
        )
        .where(and(...where))
        .groupBy(stockBalances.itemId);
    const sums = tx
      ? await read(tx)
      : await withTx(this.db, scope, systemActor('stock-availability'), read, READ_ONLY);
    return sums.map((s) => ({
      itemId: s.itemId,
      onHand: new Dec(s.onHand).toFixed(4),
      reserved: new Dec(s.reserved).toFixed(4),
      available: Dec.max(new Dec(s.onHand).minus(s.reserved), 0).toFixed(4),
    }));
  }
}
