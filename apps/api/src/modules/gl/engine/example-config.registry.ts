// Tables whose example rows (is_example) an adviser signs off before the books go live (P7 unit F06;
// names/finance/api.md section 3). F06 registers gl_accounts and posting_rule_sets; F20, F23, F26 and F28 add theirs.
import type { AdviserSignoffArea } from '@bos/contracts';
import { Injectable } from '@nestjs/common';

import type { DbTransaction, TxScope } from '../../../platform/db/tx';

export interface ExampleConfigSource {
  /** A table with the columns is_example and signoff_id. */
  table: string;
  area: AdviserSignoffArea;
  countExample(tx: DbTransaction, scope: TxScope): Promise<number>;
  /** Sets is_example = false and signoff_id; returns the number of rows changed. */
  markReviewed(
    tx: DbTransaction,
    scope: TxScope,
    ids: readonly string[],
    signoffId: string,
  ): Promise<number>;
}

@Injectable()
export class ExampleConfigRegistry {
  register(_source: ExampleConfigSource): void {
    throw new Error('not implemented');
  }

  sources(): readonly ExampleConfigSource[] {
    throw new Error('not implemented');
  }
}
