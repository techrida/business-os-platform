// Reads of stock returns (P7 unit S34): the list and the view the customer return service shares.
import type { ListStockReturnsQuery, StockReturnListItem, StockReturnView } from '@bos/contracts';
import { Inject, Injectable } from '@nestjs/common';

import { can } from '../../../platform/authz/can';
import { DB, type Db } from '../../../platform/db/db.module';
import type { DbTransaction, TxScope } from '../../../platform/db/tx';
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

  list(query: ListStockReturnsQuery): Promise<{ rows: StockReturnListItem[]; total: number }> {
    void query;
    throw new Error('not implemented');
  }

  get(id: string): Promise<StockReturnView> {
    void id;
    throw new Error('not implemented');
  }

  /** Used by CustomerReturnsService inside its own transaction. */
  view(
    tx: DbTransaction,
    scope: TxScope,
    id: string,
    opts: ReturnViewOpts,
  ): Promise<StockReturnView> {
    void tx;
    void scope;
    void id;
    void opts;
    throw new Error('not implemented');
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
