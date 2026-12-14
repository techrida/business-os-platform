import type { TieOutDto } from '@bos/contracts';
import { moneyToString, parseMoney } from '@bos/money-rules';
import { Injectable } from '@nestjs/common';

import type { DbTransaction } from '../../../platform/db/db.module';
import type { TxScope } from '../../../platform/db/tx';
import { TieOutRegistry } from '../engine/tie-out.registry';

@Injectable()
export class GlTieOutService {
  constructor(private readonly registry: TieOutRegistry) {}

  runAll(tx: DbTransaction, scope: TxScope, asOf: string): Promise<TieOutDto[]> {
    return this.runChecks(tx, scope, asOf);
  }

  private async runChecks(tx: DbTransaction, scope: TxScope, asOf: string): Promise<TieOutDto[]> {
    const results: TieOutDto[] = [];
    for (const check of this.registry.checks()) {
      const result = await check.run(tx, scope, asOf);
      const left = parseMoney(result.left);
      const right = parseMoney(result.right);
      results.push({
        key: check.key,
        label: check.label,
        left: moneyToString(left),
        right: moneyToString(right),
        difference: moneyToString(left.minus(right)),
        explainedBy: result.explainedBy,
      });
    }
    return results;
  }
}
