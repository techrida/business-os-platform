import { describe, expect, it } from 'vitest';

import { dayDistance, suggestMatches } from './match-suggester';

describe('bank reconciliation match suggestions', () => {
  it('R2 suggests by reference first, then by a single amount and date, each book line once, never beyond 3 days', () => {
    const statement = [
      {
        id: 's1',
        txnDate: '2026-08-10',
        lineNo: 1,
        signed: '-500.00',
        reference: 'CHQ 1234',
        description: 'Cheque payment',
      },
      {
        id: 's2',
        txnDate: '2026-08-11',
        lineNo: 2,
        signed: '-500.00',
        reference: null,
        description: 'Payment',
      },
      {
        id: 's3',
        txnDate: '2026-08-20',
        lineNo: 3,
        signed: '-500.00',
        reference: null,
        description: 'Payment',
      },
    ];
    const book = [
      {
        journalLineId: 'b1',
        date: '2026-08-08',
        signed: '-500.00',
        sourceNumber: 'PV-2083-00012',
        memo: 'cheque chq1234',
      },
      {
        journalLineId: 'b2',
        date: '2026-08-09',
        signed: '-500.00',
        sourceNumber: null,
        memo: null,
      },
      {
        journalLineId: 'b3',
        date: '2026-08-16',
        signed: '-500.00',
        sourceNumber: null,
        memo: null,
      },
    ];

    expect(suggestMatches(statement, book)).toEqual([
      { statementLineId: 's1', journalLineIds: ['b1'], reason: 'reference' },
      { statementLineId: 's2', journalLineIds: ['b2'], reason: 'amount_date' },
    ]);
    expect(dayDistance('2026-07-31', '2026-08-03')).toBe(3);
  });
});
