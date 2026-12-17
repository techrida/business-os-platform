import { describe, expect, it } from 'vitest';

import { parseSignForm, parseWaiveForm, parseYearCloseForm } from './forms';

const PERIOD_ID = '11111111-1111-4111-8111-111111111111';
const YEAR_ID = '22222222-2222-4222-8222-222222222222';

describe('close checklist forms', () => {
  it('parses sign and waive forms', () => {
    const waiveMissing = new FormData();
    waiveMissing.set('periodId', PERIOD_ID);
    waiveMissing.set('key', 'bank_reconciliations');
    waiveMissing.set('expectedVersion', '1');
    waiveMissing.set('note', '   ');
    expect(parseWaiveForm(waiveMissing)).toEqual({
      ok: false,
      errors: { note: 'Give the reason for the waiver, up to 500 characters.' },
    });

    const unknownKey = new FormData();
    unknownKey.set('periodId', PERIOD_ID);
    unknownKey.set('key', 'not_a_key');
    unknownKey.set('expectedVersion', '1');
    expect(parseWaiveForm(unknownKey).ok).toBe(false);

    const signBlankNote = new FormData();
    signBlankNote.set('periodId', PERIOD_ID);
    signBlankNote.set('key', 'inventory');
    signBlankNote.set('expectedVersion', '2');
    signBlankNote.set('note', '   ');
    expect(parseSignForm(signBlankNote)).toEqual({
      ok: true,
      data: { periodId: PERIOD_ID, key: 'inventory', body: { expectedVersion: 2 } },
    });

    const waiveOk = new FormData();
    waiveOk.set('periodId', PERIOD_ID);
    waiveOk.set('key', 'bank_reconciliations');
    waiveOk.set('expectedVersion', '2');
    waiveOk.set('note', 'Statement is late');
    expect(parseWaiveForm(waiveOk)).toEqual({
      ok: true,
      data: {
        periodId: PERIOD_ID,
        key: 'bank_reconciliations',
        body: { expectedVersion: 2, note: 'Statement is late' },
      },
    });

    const year = new FormData();
    year.set('yearId', YEAR_ID);
    year.set('periodId', PERIOD_ID);
    year.set('expectedVersion', '3');
    expect(parseYearCloseForm(year)).toEqual({
      ok: true,
      data: { yearId: YEAR_ID, periodId: PERIOD_ID, body: { expectedVersion: 3 } },
    });
  });
});
