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
  private readonly byKey = new Map<TieOutKey, TieOutCheck>();

  register(check: TieOutCheck): void {
    if (this.byKey.has(check.key)) throw new Error(`tie-out "${check.key}" is already registered`);
    this.byKey.set(check.key, check);
  }

  /** Sorted by the number after T: T1, T2, ... T12. */
  checks(): readonly TieOutCheck[] {
    return [...this.byKey.values()].sort((a, b) => Number(a.key.slice(1)) - Number(b.key.slice(1)));
  }

  get(key: TieOutKey): TieOutCheck | undefined {
    return this.byKey.get(key);
  }
}
