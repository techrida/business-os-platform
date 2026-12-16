import { Inject, Injectable, Optional } from '@nestjs/common';

import type { DbTransaction } from '../../../platform/db/db.module';
import type { Actor, TxScope } from '../../../platform/db/tx';
import type { PayoutLineRow, PayoutRow } from '@bos/db';
import { LedgerService } from '../../ledger/ledger.service';
import type { EmployeeSalaryBranch } from '../../payouts/employee/employee-payee.handler';
import { PAYROLL_OUTPUTS_CLOCK } from './salary-payout.rules';

@Injectable()
export class SalaryPayoutBranch implements EmployeeSalaryBranch {
  constructor(
    private readonly ledger: LedgerService,
    @Optional()
    @Inject(PAYROLL_OUTPUTS_CLOCK)
    private readonly clock: () => Date = () => new Date(),
  ) {}

  onConfirmed(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    payout: PayoutRow,
    lines: PayoutLineRow[],
  ): Promise<void> {
    void tx;
    void scope;
    void actor;
    void payout;
    void lines;
    void this.ledger;
    void this.clock;
    return Promise.reject(new Error('not implemented'));
  }

  onReversed(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    payout: PayoutRow,
    lines: PayoutLineRow[],
    reason: string,
  ): Promise<void> {
    void tx;
    void scope;
    void actor;
    void payout;
    void lines;
    void reason;
    return Promise.reject(new Error('not implemented'));
  }

  lineLabels(
    tx: DbTransaction,
    scope: TxScope,
    lines: readonly PayoutLineRow[],
  ): Promise<Map<string, string>> {
    void tx;
    void scope;
    void lines;
    return Promise.reject(new Error('not implemented'));
  }
}
