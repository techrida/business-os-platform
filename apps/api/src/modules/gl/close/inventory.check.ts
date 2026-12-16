import type { CloseCheckResult } from '@bos/contracts';
import { Injectable, type OnModuleInit } from '@nestjs/common';

import type { DbTransaction } from '../../../platform/db/db.module';
import type { TxScope } from '../../../platform/db/tx';
import { StockCloseReadService } from '../../payables/bills/stock-match/stock-close-read.service';
import { CloseCheckRegistry, type CloseCheck } from '../periods/close-check.registry';

@Injectable()
export class InventoryCloseCheck implements CloseCheck, OnModuleInit {
  readonly key = 'inventory' as const;

  constructor(
    private readonly registry: CloseCheckRegistry,
    private readonly stock: StockCloseReadService,
  ) {}

  onModuleInit(): void {
    throw new Error('not implemented');
  }

  run(
    tx: DbTransaction,
    scope: TxScope,
    period: { id: string; startDate: string; endDate: string },
  ): Promise<CloseCheckResult> {
    void tx;
    void scope;
    void period;
    throw new Error('not implemented');
  }
}
