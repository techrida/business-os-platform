import { describe, expect, it } from 'vitest';

import { readFileReturnForm, readTaxPaymentForm } from './forms';

const PERIOD = '11111111-1111-4111-8111-111111111111';
const CASH = '22222222-2222-4222-8222-222222222222';
const PROOF = '33333333-3333-4333-8333-333333333333';

function payment(overrides: Record<string, string | string[]> = {}) {
  const form = new FormData();
  form.set('periodId', PERIOD);
  form.set('method', 'bank_transfer');
  form.set('paidOn', '2026-11-20');
  form.set('account', `cash:${CASH}`);
  form.set('amount.tds', '1.00');
  for (const [name, value] of Object.entries(overrides)) {
    form.delete(name);
    if (Array.isArray(value)) for (const item of value) form.append(name, item);
    else form.set(name, value);
  }
  return form;
}

describe('W2 reads the filing and payment forms', () => {
  it('reads the payment form and requires proof', () => {
    const missing = readTaxPaymentForm(payment());
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.errors['proofDocumentIds']).toBeTruthy();

    const ok = readTaxPaymentForm(payment({ proofDocumentIds: [PROOF] }));
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.body.lines).toEqual([{ kind: 'tds', fiscalPeriodId: PERIOD, amount: '1.00' }]);
      expect(ok.body.fromCashAccountId).toBe(CASH);
      expect(ok.body.proofDocumentIds).toEqual([PROOF]);
    }
  });

  it('reads the filing form and asks for a reference', () => {
    const form = new FormData();
    form.set('expectedVersion', '1');
    form.set('filedOn', '2026-11-20');
    form.set('proofDocumentId', PROOF);
    const missing = readFileReturnForm(form);
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.errors['filingReference']).toBeTruthy();
    const ok = readFileReturnForm(new FormData());
    void ok;
  });
});
