// Stock reads (P7 unit S23): the on-hand list, the movement list and one item's availability per warehouse.
import type {
  ItemAvailabilityView,
  ListStockMovementsQuery,
  ListStockQuery,
  StockMovementRow,
  StockRow,
} from '@bos/contracts';
import { Inject, Injectable } from '@nestjs/common';

import { DB, type Db } from '../../../../platform/db/db.module';
import { StockReadCaller } from './stock-read.caller';

@Injectable()
export class StockReadService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: StockReadCaller,
  ) {}

  listStock(_query: ListStockQuery): Promise<{ rows: StockRow[]; total: number }> {
    throw new Error('not implemented');
  }

  listMovements(
    _query: ListStockMovementsQuery,
  ): Promise<{ rows: StockMovementRow[]; total: number }> {
    throw new Error('not implemented');
  }

  itemAvailability(_itemId: string): Promise<ItemAvailabilityView> {
    throw new Error('not implemented');
  }
}
