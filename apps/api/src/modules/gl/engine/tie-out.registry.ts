// Tie-out checks compare a ledger balance with its subledger (P7 unit F06; names/finance/api.md section 3). F07, F08,
// F17 and F32 implement TieOutCheck and register it.
import { Injectable } from '@nestjs/common';

import type { DbTransaction, TxScope } from '../../../platform/db/tx';

export type TieOutKey =
  'T1' | 'T2' | 'T3' | 'T4' | 'T5' | 'T6' | 'T7' | 'T8' | 'T9' | 'T10' | 'T11' | 'T12';
export interface TieOutCheck {
  key: TieOutKey;
  label: string;
  run(
    tx: DbTransaction,
    scope: TxScope,
    asOf: string,
  ): Promise<{ left: string; right: string; explainedBy: string | null }>;
}

@Injectable()
export class TieOutRegistry {
  register(_check: TieOutCheck): void {
    throw new Error('not implemented');
  }

  checks(): readonly TieOutCheck[] {
    throw new Error('not implemented');
  }

  get(_key: TieOutKey): TieOutCheck | undefined {
    throw new Error('not implemented');
  }
}
