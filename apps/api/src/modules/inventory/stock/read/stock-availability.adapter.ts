// The real StockAvailabilityPort (P7 unit S23): sums stock_balances over storage locations, per item.
import { Inject, Injectable } from '@nestjs/common';

import { DB, type Db } from '../../../../platform/db/db.module';
import type { TxScope } from '../../../../platform/db/tx';
import type { ItemAvailability, StockAvailabilityPort } from '../../ports/stock-availability.port';

@Injectable()
export class StockAvailabilityAdapter implements StockAvailabilityPort {
  constructor(@Inject(DB) private readonly db: Db) {}

  forItems(
    _scope: TxScope,
    _itemIds: readonly string[],
    _warehouseId?: string,
  ): Promise<ItemAvailability[]> {
    throw new Error('not implemented');
  }
}
