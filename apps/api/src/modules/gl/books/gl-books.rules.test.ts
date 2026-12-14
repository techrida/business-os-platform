import { describe, expect, it } from 'vitest';

import type { GlBooksDto, TieOutDto } from '@bos/contracts';
import { exceptionText, glBooksDto, nextGeneration, runStatusOf } from './gl-books.rules';

const extras: Pick<
  GlBooksDto,
  | 'unpostedEvents'
  | 'openExceptions'
  | 'runningRunId'
  | 'missingRoles'
  | 'exampleRows'
  | 'activeRuleSetId'
> = {
  unpostedEvents: 0,
  openExceptions: 0,
  runningRunId: null,
  missingRoles: [],
  exampleRows: 0,
  activeRuleSetId: null,
};

const tieOut = (difference: string, explainedBy: string | null = null): TieOutDto => ({
  key: 'T1',
  label: 'Coverage',
  left: difference,
  right: '0.00',
  difference,
  explainedBy,
});

describe('glBooksDto', () => {
  it('reads a missing books row as setup', () => {
    const dto = glBooksDto(undefined, extras);
    expect(dto).toMatchObject({
      state: 'setup',
      currentGeneration: 0,
      booksStartDate: null,
      lateDatePolicy: 'first_open_period',
      roundingToleranceNpr: '0.05',
      version: 1,
      createdAt: null,
      trialStartedAt: null,
      trialStartedBy: null,
      openedAt: null,
      openedBy: null,
    });
    expect(dto.updatedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });
});

describe('runStatusOf', () => {
  it.each([
    { name: 'all zero', ties: [tieOut('0.00')], want: 'clean' },
    { name: 'unexplained difference', ties: [tieOut('0.01')], want: 'not_clean' },
    { name: 'explained difference', ties: [tieOut('0.01', 'reviewed')], want: 'clean' },
  ] as const)('$name', ({ ties, want }) => {
    expect(runStatusOf(ties)).toBe(want);
  });
});

describe('exceptionText', () => {
  it.each([
    { code: 'NO_RULE', detail: { nothingToPost: 'true' }, want: 'Nothing to post.' },
    {
      code: 'NO_RULE',
      detail: { eventType: 'invoice.issued' },
      want: 'No posting rule for invoice.issued.',
    },
    {
      code: 'NO_ACCOUNT',
      detail: { roleKey: 'ar_control' },
      want: 'No account is set for Trade receivables.',
    },
    {
      code: 'NO_ACCOUNT',
      detail: { linkPurpose: 'vendor_expense' },
      want: 'No account is set for vendor_expense.',
    },
    { code: 'NO_ACCOUNT', detail: {}, want: 'No account is set for this line.' },
    { code: 'UNBALANCED', detail: { differenceNpr: '12.00' }, want: 'The lines differ by 12.00.' },
    {
      code: 'PERIOD_CLOSED',
      detail: { periodName: 'Shrawan 2083' },
      want: 'Shrawan 2083 is closed.',
    },
    {
      code: 'PERIOD_NOT_SET_UP',
      detail: { accountingDate: '2026-08-20' },
      want: 'No accounting period covers 2026-08-20.',
    },
    { code: 'SOURCE_MISSING', detail: {}, want: 'The document could not be read.' },
    { code: 'EXAMPLE_CONFIG', detail: {}, want: 'A rule or account is still marked Example.' },
  ] as const)('$code → $want', ({ code, detail, want }) => {
    expect(exceptionText(code, detail)).toBe(want);
  });
});

describe('nextGeneration', () => {
  it('allocates after the current generation and every prior run', () => {
    expect(nextGeneration(1, 0)).toBe(2);
    expect(nextGeneration(2, 3)).toBe(4);
  });
});
