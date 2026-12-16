import { randomUUID } from 'node:crypto';

import { PostingEventV2Schema } from '@bos/contracts';
import type { PayoutRow } from '@bos/db';
import { ConflictException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';

import { PayoutError } from '../payout.errors';
import {
  checkHandoffs,
  componentKeyOf,
  employeePostingEvent,
  employeeReversalEvent,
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

const payout = (direction: 'pay' | 'collect' = 'pay', number: string | null = null): PayoutRow => {
  const now = new Date('2026-12-15T10:00:00.000Z');
  return {
    id: randomUUID(),
    tenantId: randomUUID(),
    organizationId: randomUUID(),
    number,
    seq: number === null ? null : 1,
    fiscalYear: number === null ? null : '2083/84',
    payeeKind: 'employee',
    vendorId: null,
    employeeId: randomUUID(),
    payrollRunId: null,
    paymentRequestId: null,
    direction,
    method: 'bank_transfer',
    fromBankAccountId: randomUUID(),
    fromCashAccountId: null,
    payeeBankLast4: null,
    currency: 'NPR',
    amount: '1500.00',
    paidOn: '2026-12-15',
    bankReference: null,
    chequeId: null,
    status: number === null ? 'recorded' : 'confirmed',
    recordedBy: randomUUID(),
    confirmedBy: number === null ? null : randomUUID(),
    confirmedAt: number === null ? null : now,
    soleEligibleReason: null,
    rejectionReason: null,
    reversalReason: null,
    reversedBy: null,
    reversedAt: null,
    fxRate: null,
    fxSource: null,
    fxDate: null,
    amountNpr: null,
    batchId: null,
    version: 1,
    createdAt: now,
    updatedAt: now,
  };
};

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

  it('R2 builds the confirmed and reversed events', () => {
    const pay = payout('pay');
    const payEvent = employeePostingEvent(pay, [
      { amount: '1000.00', kind: 'expense_reimbursement', sourceNumber: 'EC-001' },
      { amount: '500.00', kind: 'advance_disbursement', sourceNumber: 'ADV-001' },
    ]);
    expect(payEvent).toEqual({
      eventType: 'finance.employee_payout.confirmed',
      sourceType: 'employee_payout',
      sourceId: pay.id,
      accountingDate: pay.paidOn,
      documentDate: pay.paidOn,
      currency: 'NPR',
      fxRate: '1',
      fxSource: null,
      fxDate: null,
      party: { kind: 'employee', id: pay.employeeId },
      components: [
        {
          key: 'reimbursement',
          amount: '1000.00',
          amountNpr: '1000.00',
          link: { ownerType: 'company_bank_account', ownerId: pay.fromBankAccountId },
          dims: { employeeId: pay.employeeId },
          memo: 'EC-001',
        },
        {
          key: 'advance',
          amount: '500.00',
          amountNpr: '500.00',
          link: { ownerType: 'company_bank_account', ownerId: pay.fromBankAccountId },
          dims: { employeeId: pay.employeeId },
          memo: 'ADV-001',
        },
      ],
    });
    expect(payEvent.documentNumber).toBeUndefined();

    const collect = payout('collect');
    const collectEvent = employeePostingEvent(collect, [
      { amount: '250.00', kind: 'advance_refund_due', sourceNumber: 'ADV-REF-001' },
    ]);
    expect(collectEvent.eventType).toBe('finance.employee_refund.confirmed');
    expect(collectEvent.components).toEqual([
      {
        key: 'refund',
        amount: '250.00',
        amountNpr: '250.00',
        link: { ownerType: 'company_bank_account', ownerId: collect.fromBankAccountId },
        dims: { employeeId: collect.employeeId },
        memo: 'ADV-REF-001',
      },
    ]);
    expect(() =>
      employeePostingEvent(pay, [
        { amount: '250.00', kind: 'advance_refund_due', sourceNumber: 'ADV-REF-001' },
      ]),
    ).toThrow('direction and handoff kind disagree');
    expect(() =>
      employeePostingEvent(collect, [
        { amount: '250.00', kind: 'expense_reimbursement', sourceNumber: 'EC-001' },
      ]),
    ).toThrow('direction and handoff kind disagree');

    const payReversal = employeeReversalEvent({ ...pay, number: 'PV-2083-0001' }, '2026-12-16');
    expect(payReversal).toMatchObject({
      eventType: 'finance.employee_payout.reversed',
      sourceType: 'employee_payout',
      sourceId: pay.id,
      accountingDate: '2026-12-16',
      documentDate: pay.paidOn,
      documentNumber: 'PV-2083-0001',
      components: [],
      reverses: {
        sourceType: 'employee_payout',
        sourceId: pay.id,
        eventType: 'finance.employee_payout.confirmed',
      },
    });
    const collectReversal = employeeReversalEvent(collect, '2026-12-16');
    expect(collectReversal.eventType).toBe('finance.employee_refund.reversed');
    expect(collectReversal.reverses).toEqual({
      sourceType: 'employee_payout',
      sourceId: collect.id,
      eventType: 'finance.employee_refund.confirmed',
    });
    for (const event of [payEvent, collectEvent, payReversal, collectReversal]) {
      expect(PostingEventV2Schema.parse(event)).toEqual(event);
    }
  });
});
