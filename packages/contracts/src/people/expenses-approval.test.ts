import { describe, expect, it } from 'vitest';

import { ExpenseApprovalFactsSchema, ExpenseApprovalSnapshotSchema } from './expenses.js';
import { ExpenseHandoffDtoSchema } from './expenses-handoffs.js';

describe('expense approval contracts', () => {
  it('C1 facts, snapshot and handoff DTO parse; a band outside the three is refused', () => {
    const facts = {
      lineManagerUserId: '10000000-0000-4000-8000-000000000001',
      amountNpr: '1500.00',
      band: 'management',
      overPolicy: false,
    } as const;
    expect(ExpenseApprovalFactsSchema.parse(facts)).toEqual(facts);
    expect(ExpenseApprovalFactsSchema.safeParse({ ...facts, band: 'board' }).success).toBe(false);

    const snapshot = {
      employeeName: 'Anita Break',
      purpose: 'Client visit',
      totalNpr: '1500.00',
      payableNpr: '1500.00',
      lines: [{ categoryName: 'Travel', amountNpr: '1500.00' }],
    };
    expect(ExpenseApprovalSnapshotSchema.parse(snapshot)).toEqual(snapshot);
    expect(
      ExpenseApprovalSnapshotSchema.safeParse({ ...snapshot, internalNote: 'private' }).success,
    ).toBe(false);

    const handoff = {
      id: '10000000-0000-4000-8000-000000000002',
      kind: 'expense_reimbursement',
      sourceType: 'expense_claim',
      sourceId: '10000000-0000-4000-8000-000000000003',
      employeeId: '10000000-0000-4000-8000-000000000004',
      direction: 'pay_employee',
      amountNpr: '1500.00',
      status: 'open',
      financeRefId: null,
      financeReference: null,
      pickedAt: null,
      doneAt: null,
      cancelledAt: null,
      reopenCount: 0,
      reopenReason: null,
      version: 1,
      createdAt: '2026-12-07T06:00:00+05:45',
      updatedAt: '2026-12-07T06:00:00+05:45',
      employee: {
        id: '10000000-0000-4000-8000-000000000004',
        employeeNo: 'E-0001',
        displayName: 'Anita Break',
        userId: '10000000-0000-4000-8000-000000000005',
      },
      sourceNumber: 'EXP-2026-0001',
    };
    expect(ExpenseHandoffDtoSchema.parse(handoff)).toEqual(handoff);
  });
});
