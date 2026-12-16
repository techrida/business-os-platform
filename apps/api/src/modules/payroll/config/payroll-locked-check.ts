// The one locked-run registry (R-47): F30 registers its check; F28 and F29 ask it.
import { Injectable } from '@nestjs/common';

import type { DbTransaction, TxScope } from '../../../platform/db/tx';
import { PayrollError } from './payroll-components.service';

/** True when a locked payroll run covers fromDate or a later day. F30 registers one (R-47). */
export type PayrollLockedDateCheck = (
  tx: DbTransaction,
  scope: TxScope,
  fromDate: string,
) => Promise<boolean>;

@Injectable()
export class PayrollLockedCheck {
  private readonly checks: PayrollLockedDateCheck[] = [];

  register(check: PayrollLockedDateCheck): void {
    this.checks.push(check);
  }

  async lockedFrom(tx: DbTransaction, scope: TxScope, fromDate: string): Promise<boolean> {
    for (const check of this.checks) {
      if (await check(tx, scope, fromDate)) return true;
    }
    return false;
  }

  async assertOpen(tx: DbTransaction, scope: TxScope, fromDate: string): Promise<void> {
    if (await this.lockedFrom(tx, scope, fromDate)) {
      throw new PayrollError(
        'payroll_version_overlaps_locked_run',
        `A locked payroll run already covers ${fromDate} or a later day`,
        { effectiveFrom: fromDate },
      );
    }
  }
}
