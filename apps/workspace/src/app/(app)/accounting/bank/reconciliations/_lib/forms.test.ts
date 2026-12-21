import { describe, expect, it } from 'vitest';

import { parseMatch, parseReopen, parseStart } from './forms';

const ACCOUNT_ID = '11111111-1111-4111-8111-111111111111';
const RECONCILIATION_ID = '22222222-2222-4222-8222-222222222222';
const STATEMENT_LINE_IDS = [
  '33333333-3333-4333-8333-333333333333',
  '44444444-4444-4444-8444-444444444444',
];
const JOURNAL_LINE_IDS = [
  '55555555-5555-4555-8555-555555555555',
  '66666666-6666-4666-8666-666666666666',
];

describe('reconciliation forms', () => {
  it('parses start, match and reopen forms', () => {
    const missingAccount = new FormData();
    missingAccount.set('asOfDate', '2026-08-15');
    missingAccount.set('statementBalance', '125000.50');
    expect(parseStart(missingAccount)).toEqual({
      ok: false,
      errors: { bankAccountId: 'Choose a bank account.' },
    });

    const invalidBalance = new FormData();
    invalidBalance.set('bankAccountId', ACCOUNT_ID);
    invalidBalance.set('asOfDate', '2026-08-15');
    invalidBalance.set('statementBalance', '12.345');
    expect(parseStart(invalidBalance)).toEqual({
      ok: false,
      errors: {
        statementBalance: 'Enter the statement balance, for example 125000.50.',
      },
    });

    const match = new FormData();
    match.set('id', RECONCILIATION_ID);
    match.set('expectedVersion', '3');
    for (const id of STATEMENT_LINE_IDS) match.append('statementLineIds', id);
    for (const id of JOURNAL_LINE_IDS) match.append('journalLineIds', id);
    expect(parseMatch(match)).toEqual({
      ok: true,
      id: RECONCILIATION_ID,
      data: {
        expectedVersion: 3,
        statementLineIds: STATEMENT_LINE_IDS,
        journalLineIds: JOURNAL_LINE_IDS,
      },
    });

    const missingMatchSide = new FormData();
    missingMatchSide.set('id', RECONCILIATION_ID);
    missingMatchSide.set('expectedVersion', '3');
    expect(parseMatch(missingMatchSide)).toEqual({
      ok: false,
      errors: { statementLineIds: 'Tick at least one line on each side.' },
    });

    const emptyReason = new FormData();
    emptyReason.set('id', RECONCILIATION_ID);
    emptyReason.set('expectedVersion', '3');
    emptyReason.set('reason', '');
    expect(parseReopen(emptyReason)).toEqual({
      ok: false,
      errors: { reason: 'Give a reason.' },
    });
  });
});
