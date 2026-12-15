// The one locked-run registry (R-47): F30 registers its check; F28 and F29 ask it.
import { Injectable } from '@nestjs/common';

import type { DbTransaction, TxScope } from '../../../platform/db/tx';

/** True when a locked payroll run covers fromDate or a later day. F30 registers one (R-47). */
export type PayrollLockedDateCheck = (
  tx: DbTransaction,
  scope: TxScope,
  fromDate: string,
) => Promise<boolean>;

@Injectable()
export class PayrollLockedCheck {
  private readonly checks: PayrollLockedDateCheck[] = [];

  register(_check: PayrollLockedDateCheck): void {
    throw new Error('not implemented');
  }

  lockedFrom(_tx: DbTransaction, _scope: TxScope, _fromDate: string): Promise<boolean> {
    throw new Error('not implemented');
  }

  assertOpen(_tx: DbTransaction, _scope: TxScope, _fromDate: string): Promise<void> {
    throw new Error('not implemented');
  }
}
