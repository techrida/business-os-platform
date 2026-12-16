import { Inject, Injectable } from '@nestjs/common';

import type { DbTransaction, TxScope } from '../../platform/db/tx';
import type {
  PeriodReopenListener,
  PeriodReopenScope,
} from '../attendance/periods/period-reopen.ports';
import { REGISTER_REOPEN_LISTENER_KEY } from './payroll-inputs.rules';
import { PAYROLL_RUN_STATUS_PORT, type PayrollRunStatusPort } from './payroll-run-status.port';

@Injectable()
export class RegisterReopenListener implements PeriodReopenListener {
  readonly key = REGISTER_REOPEN_LISTENER_KEY;
  constructor(@Inject(PAYROLL_RUN_STATUS_PORT) private readonly runStatus: PayrollRunStatusPort) {}

  canReopen(
    tx: DbTransaction,
    scope: TxScope,
    periodId: string,
    reopenScope: PeriodReopenScope,
  ): Promise<{ ok: true } | { ok: false; code: string; message: string }> {
    void tx;
    void scope;
    void periodId;
    void reopenScope;
    void this.runStatus;
    throw new Error('not implemented');
  }

  onReopened(
    tx: DbTransaction,
    scope: TxScope,
    periodId: string,
    reopenScope: PeriodReopenScope,
    reason: string,
  ): Promise<void> {
    void tx;
    void scope;
    void periodId;
    void reopenScope;
    void reason;
    throw new Error('not implemented');
  }
}
