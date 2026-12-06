// Default STOCK_AVAILABILITY_PORT adapter (P7 S00): no stock rows until S23 binds the real read.
import { Injectable } from '@nestjs/common';

import type { TxScope } from '../../../platform/db/tx';
import type { ItemAvailability, StockAvailabilityPort } from './stock-availability.port';

@Injectable()
export class NoopStockAvailabilityAdapter implements StockAvailabilityPort {
  forItems(
    _scope: TxScope,
    _itemIds: readonly string[],
    _warehouseId?: string,
  ): Promise<ItemAvailability[]> {
    return Promise.reject(new Error('not implemented'));
  }
}
