import { randomUUID } from 'node:crypto';

import { ConflictException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';

import { PayoutError } from '../payout.errors';
import {
  checkHandoffs,
  componentKeyOf,
  needsEmployeeBankAccount,
  type HandoffForPayout,
} from './employee-payout.rules';

const handoff = (over: Partial<HandoffForPayout> = {}): HandoffForPayout => ({
  id: randomUUID(),
  kind: 'expense_reimbursement',
  employeeId: randomUUID(),
  direction: 'pay_employee',
  amountNpr: '0.10',
  status: 'open',
  sourceNumber: 'EC-001',
  ...over,
});

function thrown(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  throw new Error('Expected function to throw');
}

describe('employee payout rules', () => {
  it('R1 checks handoffs and maps kinds', () => {
    const employeeId = randomUUID();
    expect(
      checkHandoffs([
        handoff({ employeeId, amountNpr: '0.10' }),
        handoff({ employeeId, amountNpr: '0.20' }),
      ]),
    ).toEqual({ employeeId, direction: 'pay', amount: '0.30' });

    const picked = handoff({ status: 'picked' });
    const notOpen = thrown(() => checkHandoffs([picked]));
    expect(notOpen).toBeInstanceOf(ConflictException);
    expect((notOpen as ConflictException).getStatus()).toBe(409);
    expect((notOpen as ConflictException).getResponse()).toMatchObject({
      code: 'HANDOFF_NOT_OPEN',
      details: { handoffId: picked.id },
    });

    const payrollRecovery = handoff({ kind: 'advance_payroll_recovery' });
    expect(() => checkHandoffs([payrollRecovery])).toThrow(ConflictException);

    const firstEmployee = randomUUID();
    const invalid = thrown(() =>
      checkHandoffs([
        handoff({ employeeId: firstEmployee }),
        handoff({ employeeId: randomUUID() }),
      ]),
    );
    expect(invalid).toBeInstanceOf(PayoutError);
    expect((invalid as PayoutError).code).toBe('PAYOUT_LINES_INVALID');
    expect((invalid as PayoutError).getStatus()).toBe(422);

    const mixedDirections = thrown(() =>
      checkHandoffs([
        handoff({ employeeId: firstEmployee, direction: 'pay_employee' }),
        handoff({ employeeId: firstEmployee, direction: 'collect_from_employee' }),
      ]),
    );
    expect(mixedDirections).toBeInstanceOf(PayoutError);
    expect((mixedDirections as PayoutError).code).toBe('PAYOUT_LINES_INVALID');

    expect(componentKeyOf('expense_reimbursement')).toBe('reimbursement');
    expect(componentKeyOf('advance_disbursement')).toBe('advance');
    expect(componentKeyOf('advance_refund_due')).toBe('refund');
    expect(() => componentKeyOf('advance_payroll_recovery')).toThrow(
      'advance_payroll_recovery is closed by payroll',
    );
    expect(needsEmployeeBankAccount('pay', 'bank_transfer')).toBe(true);
    expect(needsEmployeeBankAccount('pay', 'wire')).toBe(true);
    expect(needsEmployeeBankAccount('pay', 'cash')).toBe(false);
    expect(needsEmployeeBankAccount('collect', 'bank_transfer')).toBe(false);
  });
});
