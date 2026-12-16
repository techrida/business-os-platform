import { Injectable } from '@nestjs/common';

import type { DbTransaction } from '../../../platform/db/db.module';
import type { TxScope } from '../../../platform/db/tx';
import { ExpensePayoutPort } from '../../expenses/handoffs/expense-payout.port';
import { PayrollInputsPort } from '../../payroll-inputs/payroll-inputs.port';
import type { PayrollRunLifecycleHook, PayrollRunRow } from '../runs/payroll-runs.service';

@Injectable()
export class PayrollRecoveryHook implements PayrollRunLifecycleHook {
  readonly key = 'finance.payroll_outputs';

  constructor(
    private readonly inputs: PayrollInputsPort,
    private readonly handoffs: ExpensePayoutPort,
  ) {}

  onLocked(tx: DbTransaction, scope: TxScope, run: PayrollRunRow): Promise<void> {
    void tx;
    void scope;
    void run;
    void this.inputs;
    void this.handoffs;
    return Promise.reject(new Error('not implemented'));
  }

  beforeSupersede(tx: DbTransaction, scope: TxScope, run: PayrollRunRow): Promise<void> {
    void tx;
    void scope;
    void run;
    return Promise.reject(new Error('not implemented'));
  }
}
