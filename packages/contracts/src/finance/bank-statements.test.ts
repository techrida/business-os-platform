import { describe, expect, it } from 'vitest';

import { SaveBankImportProfileBodySchema } from './bank-statements.js';

const validTwoColumns = {
  columnMap: { txnDate: 0, description: 1, debit: 2, credit: 3 },
  dateFormat: 'DD/MM/YYYY',
  amountStyle: 'two_columns',
  headerRows: 1,
};

const validSigned = {
  columnMap: { txnDate: 0, description: 1, amount: 2, balance: 3 },
  dateFormat: 'YYYY-MM-DD',
  amountStyle: 'signed',
  headerRows: 1,
};

describe('Bank statement contracts', () => {
  it('C1 profile rules: one use per column, the amount columns of the style', () => {
    expect(SaveBankImportProfileBodySchema.safeParse(validTwoColumns).success).toBe(true);
    expect(SaveBankImportProfileBodySchema.safeParse(validSigned).success).toBe(true);

    const reused = SaveBankImportProfileBodySchema.safeParse({
      ...validTwoColumns,
      columnMap: { txnDate: 0, description: 0, debit: 2, credit: 3 },
    });
    expect(reused.success).toBe(false);
    if (!reused.success)
      expect(reused.error.issues[0]?.message).toBe('Each column can be used once');

    const twoColumnsWithoutCredit = SaveBankImportProfileBodySchema.safeParse({
      ...validTwoColumns,
      columnMap: { txnDate: 0, description: 1, debit: 2 },
    });
    expect(twoColumnsWithoutCredit.success).toBe(false);

    const signedWithDebit = SaveBankImportProfileBodySchema.safeParse({
      ...validSigned,
      columnMap: { txnDate: 0, description: 1, amount: 2, debit: 3 },
    });
    expect(signedWithDebit.success).toBe(false);
  });
});
