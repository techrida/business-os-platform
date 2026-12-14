import {
  PERIOD_CLOSE_ITEM_KEYS,
  type CloseCheckResult,
  type PeriodCloseItemKey,
} from '@bos/contracts';
import { Injectable } from '@nestjs/common';

import type { DbTransaction } from '../../../platform/db/db.module';
import type { TxScope } from '../../../platform/db/tx';

export interface CloseCheck {
  key: PeriodCloseItemKey;
  run(
    tx: DbTransaction,
    scope: TxScope,
    period: { id: string; startDate: string; endDate: string },
  ): Promise<CloseCheckResult>;
}

@Injectable()
export class CloseCheckRegistry {
  private readonly checks = new Map<PeriodCloseItemKey, CloseCheck>();

  register(check: CloseCheck): void {
    if (this.checks.has(check.key)) {
      throw new Error(`close check "${check.key}" is already registered`);
    }
    this.checks.set(check.key, check);
  }

  async runAll(
    tx: DbTransaction,
    scope: TxScope,
    period: { id: string; startDate: string; endDate: string },
  ): Promise<{ key: PeriodCloseItemKey; registered: boolean; result: CloseCheckResult }[]> {
    const results: {
      key: PeriodCloseItemKey;
      registered: boolean;
      result: CloseCheckResult;
    }[] = [];
    for (const key of PERIOD_CLOSE_ITEM_KEYS) {
      const check = this.checks.get(key);
      results.push(
        check === undefined
          ? {
              key,
              registered: false,
              result: { ok: false, blockers: 0, detail: 'No check installed' },
            }
          : { key, registered: true, result: await check.run(tx, scope, period) },
      );
    }
    return results;
  }
}
