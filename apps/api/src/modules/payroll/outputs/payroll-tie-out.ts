import { Injectable } from '@nestjs/common';

import type { DbTransaction, TxScope } from '../../../platform/db/tx';
import type { TieOutCheck } from '../../gl/engine/tie-out.registry';
import { ExpensePayoutPort } from '../../expenses/handoffs/expense-payout.port';

export const T11_LABEL = 'Employees and payroll';

@Injectable()
export class PayrollTieOut {
  constructor(private readonly handoffs: ExpensePayoutPort) {}

  check(): TieOutCheck {
    void this.handoffs;
    return {
      key: 'T11',
      label: T11_LABEL,
      run: (
        _tx: DbTransaction,
        _scope: TxScope,
        _asOf: string,
      ): Promise<{ left: string; right: string; explainedBy: string | null }> =>
        Promise.reject(new Error('not implemented')),
    };
  }
}
