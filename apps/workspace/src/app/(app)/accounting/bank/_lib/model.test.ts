import { describe, expect, it } from 'vitest';

import {
  BANK_ENTRY_KIND_LABELS,
  BANK_ENTRY_STATUS,
  CHEQUE_STATUS,
  parseAccountChoice,
  readBankEntryForm,
} from './model';

const ID = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const form = (overrides: Record<string, string> = {}) => {
  const result = new FormData();
  for (const [name, value] of Object.entries({
    kind: 'transfer',
    from: `bank:${ID}`,
    to: `cash:${OTHER}`,
    amount: '125.50',
    currency: 'NPR',
    entryDate: '2026-12-14',
    ...overrides,
  }))
    result.set(name, value);
  return result;
};

describe('bank labels', () => {
  it('names every bank-entry kind and status', () => {
    expect(BANK_ENTRY_KIND_LABELS).toEqual({
      transfer: 'Transfer',
      bank_charge: 'Bank charge',
      interest: 'Interest',
      cash_deposit: 'Cash deposit',
      cash_withdrawal: 'Cash withdrawal',
    });
    expect(BANK_ENTRY_STATUS.recorded.text).toBe('Recorded');
    expect(BANK_ENTRY_STATUS.confirmed.tone).toBe('success');
    expect(CHEQUE_STATUS.open.text).toBe('Open');
    expect(CHEQUE_STATUS.bounced.tone).toBe('error');
  });
});

describe('parseAccountChoice', () => {
  it('accepts a bank or cash GUID and refuses malformed choices', () => {
    expect(parseAccountChoice(`cash:${ID}`)).toEqual({ kind: 'cash', id: ID });
    expect(parseAccountChoice(`bank:${OTHER}`)).toEqual({ kind: 'bank', id: OTHER });
    expect(parseAccountChoice('bank:other-tenant')).toBeNull();
    expect(parseAccountChoice(`${ID}`)).toBeNull();
  });
});

describe('readBankEntryForm', () => {
  it('maps bank and cash selections and omits NPR rate fields', () => {
    expect(
      readBankEntryForm(form({ fxRate: '1.25', fxSource: 'manual', fxDate: '2026-12-14' })),
    ).toEqual({
      ok: true,
      body: {
        kind: 'transfer',
        fromBankAccountId: ID,
        toCashAccountId: OTHER,
        amount: '125.50',
        currency: 'NPR',
        entryDate: '2026-12-14',
      },
    });
  });

  it('shows field errors for a bad amount, date or required account', () => {
    const result = readBankEntryForm(form({ amount: '0', entryDate: 'tomorrow', from: '' }));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.amount).toMatch(/above zero/);
      expect(result.errors.entryDate).toMatch(/date the money moved/);
      expect(result.errors.from).toMatch(/money left/);
    }
  });
});
