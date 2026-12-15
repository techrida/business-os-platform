import { Injectable } from '@nestjs/common';

import type { DbTransaction, TxScope } from '../../../platform/db/tx';
import type { PostingGate } from '../engine/posting-gate.registry';
import { GlStockValuationService } from './gl-stock-valuation.service';

@Injectable()
export class SupplyPostingGate implements PostingGate {
  readonly owner = 'supply' as const;

  constructor(private readonly stockValuation: GlStockValuationService) {}

  postsFrom(tx: DbTransaction, scope: TxScope): Promise<string | null> {
    return this.stockValuation.postsFrom(tx, scope);
  }
}
