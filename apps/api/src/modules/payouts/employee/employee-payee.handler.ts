import { Inject, Injectable, Optional } from '@nestjs/common';

import type { Actor, DbTransaction, TxScope } from '../../../platform/db/tx';
import { EmployeesService } from '../../employees/employees.service';
import { ExpensePayoutPort } from '../../expenses/handoffs/expense-payout.port';
import { LedgerService } from '../../ledger/ledger.service';
import type { PayoutProofOwner } from '../payout.rules';
import type { PayoutPayeeHandler } from '../payouts.service';
import type { PayoutLineRow, PayoutRow } from '@bos/db';
import { EMPLOYEE_PAYOUT_OWNER_TYPE } from './employee-payout-owner.policy';

export const EMPLOYEE_PAYOUTS_CLOCK = Symbol('EMPLOYEE_PAYOUTS_CLOCK');

@Injectable()
export class EmployeePayeeHandler implements PayoutPayeeHandler {
  readonly payeeKind = 'employee' as const;

  constructor(
    _ledger: LedgerService,
    _handoffs: ExpensePayoutPort,
    _employees: EmployeesService,
    @Optional() @Inject(EMPLOYEE_PAYOUTS_CLOCK) _clock: () => Date = () => new Date(),
  ) {}

  onConfirmed(
    _tx: DbTransaction,
    _scope: TxScope,
    _actor: Actor,
    _payout: PayoutRow,
    _lines: PayoutLineRow[],
  ): Promise<void> {
    throw new Error('not implemented');
  }

  onReversed(
    _tx: DbTransaction,
    _scope: TxScope,
    _actor: Actor,
    _payout: PayoutRow,
    _lines: PayoutLineRow[],
    _reason: string,
  ): Promise<void> {
    throw new Error('not implemented');
  }

  onReleased(
    _tx: DbTransaction,
    _scope: TxScope,
    _actor: Actor,
    _payout: PayoutRow,
    _lines: PayoutLineRow[],
  ): Promise<void> {
    throw new Error('not implemented');
  }

  proofOwner(_payout: PayoutRow): PayoutProofOwner {
    return {
      ownerType: EMPLOYEE_PAYOUT_OWNER_TYPE,
      ownerId: _payout.employeeId!,
    };
  }
}
