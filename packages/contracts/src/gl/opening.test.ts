import { describe, expect, it } from 'vitest';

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
});
