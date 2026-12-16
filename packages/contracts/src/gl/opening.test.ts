import { describe, expect, it } from 'vitest';

import { OPENING_ITEM_IMPORT_STATUSES as CONTRACT_OPENING_ITEM_IMPORT_STATUSES } from './opening.js';
import { CreateOpeningJournalBodySchema, dayBefore, postsAsOpening } from './opening.js';

const line = (index: number) => ({
  glAccountId: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
  side: index % 2 === 0 ? ('credit' as const) : ('debit' as const),
  currency: 'NPR' as const,
  amount: '100.00',
  fxRate: '1',
});

describe('opening contracts', () => {
  it('the opening journal body takes 2 to 500 lines', () => {
    const base = { memo: 'Opening balances' };
    expect(CreateOpeningJournalBodySchema.safeParse({ ...base, lines: [line(1)] }).success).toBe(
      false,
    );
    expect(
      CreateOpeningJournalBodySchema.safeParse({
        ...base,
        lines: Array.from({ length: 501 }, (_, index) => line(index + 1)),
      }).success,
    ).toBe(false);
    expect(
      CreateOpeningJournalBodySchema.safeParse({ ...base, lines: [line(1), line(2)] }).success,
    ).toBe(true);
  });

  it('the import status lists of contracts and db are equal', async () => {
    const { OPENING_ITEM_IMPORT_STATUSES: dbStatuses } =
      await import('../../../db/src/schema/gl-opening.js');
    expect(CONTRACT_OPENING_ITEM_IMPORT_STATUSES).toEqual(dbStatuses);
  });

  it('opening events dated the day before the start post', () => {
    expect(postsAsOpening('finance.opening_item.recorded', '2026-07-16', '2026-07-17', null)).toBe(
      true,
    );
    expect(postsAsOpening('finance.opening_item.recorded', '2026-07-15', '2026-07-17', null)).toBe(
      false,
    );
    expect(postsAsOpening('invoice_issued', '2026-07-16', '2026-07-17', null)).toBe(false);
    expect(
      postsAsOpening('finance.manual_journal.posted', '2026-07-16', '2026-07-17', 'opening'),
    ).toBe(true);
    expect(
      postsAsOpening('finance.manual_journal.posted', '2026-07-16', '2026-07-17', 'adjustment'),
    ).toBe(false);
    expect(postsAsOpening('finance.manual_journal.posted', '2026-07-16', '2026-07-17', null)).toBe(
      false,
    );
    expect(
      postsAsOpening('finance.manual_journal.posted', '2026-07-15', '2026-07-17', 'opening'),
    ).toBe(false);
    expect(dayBefore('2026-03-01')).toBe('2026-02-28');
    expect(dayBefore('2028-03-01')).toBe('2028-02-29');
    expect(dayBefore('2027-01-01')).toBe('2026-12-31');
  });
});
