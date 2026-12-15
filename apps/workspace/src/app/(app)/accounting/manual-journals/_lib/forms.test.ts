import { describe, expect, it } from 'vitest';

import { formTotals, parseManualJournal } from './forms';

const ACCOUNT_1 = '11111111-1111-4111-8111-111111111111';
const ACCOUNT_2 = '22222222-2222-4222-8222-222222222222';

function formWithLines(amount = '10.00'): FormData {
  const form = new FormData();
  form.set('kind', 'adjustment');
  form.set('accountingDate', '2026-12-01');
  form.set('memo', 'Test journal');
  form.set('line:0:glAccountId', '');
  form.set('line:0:amount', '');
  form.set('line:1:glAccountId', ACCOUNT_1);
  form.set('line:1:side', 'debit');
  form.set('line:1:currency', 'NPR');
  form.set('line:1:amount', amount);
  form.set('line:1:fxRate', '');
  form.set('line:2:glAccountId', ACCOUNT_2);
  form.set('line:2:side', 'credit');
  form.set('line:2:currency', 'NPR');
  form.set('line:2:amount', '10.00');
  form.set('line:2:fxRate', '');
  return form;
}

describe('manual journal form parsing', () => {
  it('parses the journal form, skips empty rows and maps line errors', () => {
    const invalid = parseManualJournal(formWithLines('0'));
    expect(invalid).toMatchObject({
      ok: false,
      errors: { 'line:1:amount': 'Enter an amount above zero.' },
    });

    const valid = parseManualJournal(formWithLines());
    expect(valid.ok).toBe(true);
    if (!valid.ok) return;
    expect(valid.data.lines).toHaveLength(2);
    expect(valid.data.lines[0]).toMatchObject({ glAccountId: ACCOUNT_1, fxRate: '1' });
  });

  it('maps a single party id to the chosen party kind', () => {
    const form = formWithLines();
    form.set('line:1:partyId', ACCOUNT_2);
    form.set('line:1:partyType', 'vendor');
    const parsed = parseManualJournal(form);
    expect(parsed.ok && parsed.data.lines[0]).toMatchObject({ vendorPartyId: ACCOUNT_2 });
    expect(parsed.ok && parsed.data.lines[0]).not.toHaveProperty('customerPartyId');
  });
});

describe('manual journal form totals', () => {
  it('totals the lines in NPR and shows the difference', () => {
    expect(
      formTotals([
        { side: 'debit', amount: '10.00', currency: 'USD', fxRate: '133.456789' },
        { side: 'credit', amount: '9.00', currency: 'USD', fxRate: '133.456789' },
      ]),
    ).toEqual({ debitNpr: '1334.57', creditNpr: '1201.11', differenceNpr: '133.46' });
  });
});
