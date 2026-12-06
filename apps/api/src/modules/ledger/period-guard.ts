// The period check of recordPosting (P7 unit F01). F05 adds the soft-closed exception (gl.period.post_soft_closed)
// and the FOR SHARE row lock; F01 reads without a lock.
import { Injectable } from '@nestjs/common';

import type { Actor, DbTransaction, TxScope } from '../../platform/db/tx';

export interface PeriodDecision {
  /** The date to store; differs from the input only when the policy moved it. */
  accountingDate: string;
  /** null: the entity has no period at all, or an opening entry is dated the day before the books start (R-18). */
  periodId: string | null;
  periodName: string | null;
  moved: boolean;
}

export interface PeriodGuardOptions {
  /**
   * R-18: the entry is an opening entry (an opening item of F33, or a manual journal of kind `opening`). Only such an
   * entry may carry the day before the books start date when no period covers it. Left out: false.
   */
  opening?: boolean;
}

@Injectable()
export class PeriodGuard {
  resolve(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    accountingDate: string,
    options: PeriodGuardOptions = {},
  ): Promise<PeriodDecision> {
    throw new Error('not implemented');
  }
}
