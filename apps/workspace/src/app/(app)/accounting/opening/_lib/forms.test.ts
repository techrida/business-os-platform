import { describe, expect, it } from 'vitest';

import { parseOpeningJournal } from './forms';

function journalForm(rows: readonly { account: string; side: string; amount: string }[]): FormData {
  const form = new FormData();
  form.set('memo', 'Opening balances');
  rows.forEach((row, index) => {
    form.set(`line:${index}:glAccountId`, row.account);
    form.set(`line:${index}:side`, row.side);
    form.set(`line:${index}:amount`, row.amount);
  });
  return form;
}

describe('parseOpeningJournal', () => {
  it('skips empty rows and sends NPR lines', () => {
    const parsed = parseOpeningJournal(
      journalForm([
        { account: '11111111-1111-4111-8111-111111111111', side: 'debit', amount: '10.00' },
        { account: '', side: 'debit', amount: '' },
        { account: '22222222-2222-4222-8222-222222222222', side: 'credit', amount: '10.00' },
      ]),
    );

    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.data.lines).toHaveLength(2);
      expect(parsed.data.lines.map(({ currency, fxRate }) => ({ currency, fxRate }))).toEqual([
        { currency: 'NPR', fxRate: '1' },
        { currency: 'NPR', fxRate: '1' },
      ]);
    }

    const oneLine = parseOpeningJournal(
      journalForm([
        { account: '11111111-1111-4111-8111-111111111111', side: 'debit', amount: '10.00' },
      ]),
    );
    expect(oneLine).toEqual({ ok: false, errors: { lines: 'Enter at least two lines.' } });
  });
});
