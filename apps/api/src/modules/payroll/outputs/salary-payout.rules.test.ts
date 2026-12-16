import { PostingEventV2Schema } from '@bos/contracts';
import type { PayoutLineRow, PayoutRow } from '@bos/db';
import { describe, expect, it } from 'vitest';

import {
  assertSalaryLines,
  salaryPostingEvent,
  salaryReversalEvent,
} from './salary-payout.rules';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

function payout(over: Partial<PayoutRow> = {}): PayoutRow {
  return {
    id: id(600),
    payrollRunId: id(500),
    fromBankAccountId: id(700),
    paidOn: '2026-12-16',
    number: null,
    ...over,
  } as PayoutRow;
}

function line(over: Partial<PayoutLineRow> = {}): PayoutLineRow {
  return {
    id: id(601),
    payoutId: id(600),
    lineNo: 1,
    sourceKind: 'payslip',
    payslipId: id(501),
    amount: '45000.00',
    ...over,
  } as PayoutLineRow;
}

describe('salary payout rules', () => {
  it('U1 salary lines are checked', () => {
    const good = line();
    expect(() => assertSalaryLines(payout(), [good])).not.toThrow();
    expect(() => assertSalaryLines(payout({ payrollRunId: null }), [good])).toThrow(
      `salary payout ${id(600)} has a line that is not a payslip`,
    );
    expect(() =>
      assertSalaryLines(payout(), [line({ sourceKind: 'people_handoff', payslipId: null })]),
    ).toThrow(`salary payout ${id(600)} has a line that is not a payslip`);
    expect(() => assertSalaryLines(payout(), [])).toThrow(
      `salary payout ${id(600)} has a line that is not a payslip`,
    );
  });

  it('U2 salary posting events carry no employee', () => {
    const p = payout();
    const event = salaryPostingEvent(p, [line({ amount: '45000.00' })]);
    expect(event.eventType).toBe('finance.employee_payout.confirmed');
    expect(event.sourceType).toBe('employee_payout');
    expect(event.sourceId).toBe(p.id);
    expect(event.components).toEqual([
      {
        key: 'salary',
        amount: '45000.00',
        amountNpr: '45000.00',
        link: { ownerType: 'company_bank_account', ownerId: p.fromBankAccountId },
        memo: 'Salary',
      },
    ]);
    expect(event.party).toBeUndefined();
    expect(event.components[0]?.dims).toBeUndefined();
    expect(event.documentNumber).toBeUndefined();
    expect(PostingEventV2Schema.parse(event)).toEqual(event);

    const reversal = salaryReversalEvent(p, '2026-12-17');
    expect(reversal.eventType).toBe('finance.employee_payout.reversed');
    expect(reversal.sourceType).toBe('employee_payout');
    expect(reversal.components).toEqual([]);
    expect(reversal.party).toBeUndefined();
    expect(reversal.reverses).toEqual({
      sourceType: 'employee_payout',
      sourceId: p.id,
      eventType: 'finance.employee_payout.confirmed',
    });
    expect(reversal.documentNumber).toBeUndefined();
    expect(PostingEventV2Schema.parse(reversal)).toEqual(reversal);
  });
});
