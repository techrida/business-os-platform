import { describe, expect, it } from 'vitest';

import { readBatchForm } from './forms';

const ACCOUNT = '11111111-1111-4111-8111-111111111111';

describe('payroll outputs forms (F32)', () => {
  it('W1 reads the batch form', () => {
    const form = new FormData();
    form.set('fromBankAccountId', ACCOUNT);
    form.set('paidOn', '2027-01-20');
    form.set('expectedVersion', '3');
    expect(readBatchForm(form)).toEqual({
      ok: true,
      body: { fromBankAccountId: ACCOUNT, paidOn: '2027-01-20', expectedVersion: 3 },
    });

    const missing = new FormData();
    missing.set('paidOn', '2027-01-20');
    missing.set('expectedVersion', '3');
    const refused = readBatchForm(missing);
    expect(refused.ok).toBe(false);
    if (!refused.ok) {
      expect(refused.errors.fromBankAccountId).toBe('Choose the account.');
      expect(refused.errors.paidOn).toBeUndefined();
    }
  });
});
