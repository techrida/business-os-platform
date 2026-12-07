import { describe, expect, it } from 'vitest';

import { ExpenseClaimLineInputSchema, PutExpenseClaimLinesBodySchema } from './expenses.js';

const RECEIPT = '0b6f7a0e-4c1d-4e6b-9f39-2f4a8d2c1e01';
const VALID_USD_LINE = {
  expenseDate: '2026-12-07',
  categoryId: '6a1f2f0e-2c1d-4e6b-9f39-2f4a8d2c1e02',
  paymentMethod: 'company_paid',
  currency: 'USD',
  amount: '10.00',
  taxAmount: '0',
  receiptDocumentIds: [RECEIPT],
} as const;

describe('expense contracts', () => {
  it('C1 claim bodies refuse bad money, too many receipts and extra keys', () => {
    for (const bad of [
      { amount: '0' },
      { amount: '-5' },
      { amount: '1.234' },
      { currency: 'EUR' },
      { receiptDocumentIds: Array.from({ length: 11 }, () => RECEIPT) },
      { reimbursable: true },
    ]) {
      expect(
        ExpenseClaimLineInputSchema.safeParse({ ...VALID_USD_LINE, ...bad }).success,
        JSON.stringify(bad),
      ).toBe(false);
    }
    expect(ExpenseClaimLineInputSchema.safeParse(VALID_USD_LINE).success).toBe(true);
    expect(
      PutExpenseClaimLinesBodySchema.safeParse({
        expectedVersion: 1,
        lines: Array.from({ length: 101 }, () => VALID_USD_LINE),
      }).success,
    ).toBe(false);
  });
});
