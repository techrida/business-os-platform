import { describe, expect, it } from 'vitest';

import { OPENING_ITEM_IMPORT_STATUSES as DB_OPENING_ITEM_IMPORT_STATUSES } from '../../../db/src/schema/gl-opening.js';
import { OPENING_ITEM_IMPORT_STATUSES as CONTRACT_OPENING_ITEM_IMPORT_STATUSES } from './opening.js';
import { CreateOpeningJournalBodySchema } from './opening.js';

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
    expect(CreateOpeningJournalBodySchema.safeParse({ ...base, lines: [line(1)] }).success).toBe(false);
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

  it('the import status lists of contracts and db are equal', () => {
    expect(CONTRACT_OPENING_ITEM_IMPORT_STATUSES).toEqual(DB_OPENING_ITEM_IMPORT_STATUSES);
  });
});
