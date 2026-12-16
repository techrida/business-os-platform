import { describe, expect, it } from 'vitest';

import { readColumnMappingForm, readImportForm } from './forms';

const ID = '11111111-1111-4111-8111-111111111111';

function columnForm(overrides: Record<string, string> = {}): FormData {
  const form = new FormData();
  for (const [name, value] of Object.entries({
    txnDate: '1',
    description: '3',
    debit: '4',
    credit: '5',
    amountStyle: 'two_columns',
    dateFormat: 'DD/MM/YYYY',
    headerRows: '1',
    ...overrides,
  })) {
    form.set(name, value);
  }
  return form;
}

describe('bank statement import forms', () => {
  it('W1 column inputs are 1-based in the form and 0-based in the body', () => {
    const parsed = readColumnMappingForm(columnForm());
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.body.columnMap).toEqual({ txnDate: 0, description: 2, debit: 3, credit: 4 });
    }

    const zero = readColumnMappingForm(columnForm({ txnDate: '0' }));
    expect(zero.ok).toBe(false);
    if (!zero.ok) expect(zero.errors.txnDate).toBe('Enter a column number from 1.');
  });

  it('W2 reads the import form', () => {
    const form = new FormData();
    form.set('statementId', ID);
    form.set('expectedVersion', '2');
    form.set('openingBalance', '');
    form.set('closingBalance', '');
    const parsed = readImportForm(form);
    expect(parsed).toEqual({ ok: true, id: ID, body: { expectedVersion: 2 } });
  });
});
