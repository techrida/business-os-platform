import { describe, expect, it } from 'vitest';

import type { EmployeePayableDto } from '@bos/contracts';

import { readEmployeePaymentForm } from './forms';
import { groupPayables } from './group';

const employee1 = '11111111-1111-4111-8111-111111111111';
const employee2 = '22222222-2222-4222-8222-222222222222';
const handoff1 = '33333333-3333-4333-8333-333333333333';
const handoff2 = '44444444-4444-4444-8444-444444444444';
const handoff3 = '55555555-5555-4555-8555-555555555555';
const payout = '66666666-6666-4666-8666-666666666666';

function item(overrides: Partial<EmployeePayableDto> = {}): EmployeePayableDto {
  return {
    handoffId: handoff1,
    kind: 'expense_reimbursement',
    sourceNumber: 'CLM-1',
    employeeId: employee1,
    employeeName: 'Asha Rai',
    direction: 'pay',
    amountNpr: '10.00',
    status: 'open',
    payoutId: null,
    bankLast4: '4321',
    version: 1,
    ...overrides,
  };
}

describe('employee payable form helpers', () => {
  it('W1 reads payment form entries and omits an empty bank reference', () => {
    const form = new FormData();
    form.append('handoffIds', handoff1);
    form.append('handoffIds', handoff2);
    form.append('method', 'bank_transfer');
    form.append('fromBankAccountId', employee1);
    form.append('paidOn', '2026-12-15');
    form.append('bankReference', '');

    const result = readEmployeePaymentForm(form);
    expect(result).toEqual({
      ok: true,
      body: {
        handoffIds: [handoff1, handoff2],
        method: 'bank_transfer',
        fromBankAccountId: employee1,
        paidOn: '2026-12-15',
      },
    });

    const empty = new FormData();
    expect(readEmployeePaymentForm(empty)).toEqual({
      ok: false,
      errors: {
        handoffIds: 'Choose at least one item.',
        paidOn: 'Enter the date the money was paid.',
        fromBankAccountId: 'Choose the account.',
      },
    });
  });

  it('W2 groups by employee and direction and totals only open items', () => {
    const groups = groupPayables([
      item({ amountNpr: '10.10' }),
      item({ handoffId: handoff2, amountNpr: '0.20', sourceNumber: 'CLM-2' }),
      item({
        handoffId: handoff3,
        employeeId: employee2,
        employeeName: 'Bikash Rai',
        direction: 'collect',
        status: 'picked',
        payoutId: payout,
        amountNpr: '15.00',
      }),
    ]);

    expect(groups).toHaveLength(2);
    expect(groups[0]).toMatchObject({
      key: `${employee1}:pay`,
      employeeName: 'Asha Rai',
      openTotal: '10.30',
    });
    expect(groups[1]).toMatchObject({
      key: `${employee2}:collect`,
      employeeName: 'Bikash Rai',
      openTotal: '0.00',
    });
  });
});
