import { Injectable } from '@nestjs/common';

import type { DbTransaction } from '../../platform/db/db.module';
import type { TxScope } from '../../platform/db/tx';

export const PAYROLL_RUN_STATUS_PORT = Symbol('PAYROLL_RUN_STATUS_PORT');

export interface PayrollRunStatusPort {
  isRunLocked(tx: DbTransaction, scope: TxScope, financeRefId: string): Promise<boolean>;
}

/** Until Finance's F30 binds PayrollRunStatusService here: a consumed register is always treated as used by a locked run. */
@Injectable()
export class LockedByDefaultRunStatus implements PayrollRunStatusPort {
  isRunLocked(): Promise<boolean> {
    return Promise.resolve(true);
  }
}
