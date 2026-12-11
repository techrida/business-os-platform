// Shapes of the payables aging, due list and vendor statement contracts (P7 unit F12): strict queries, the five
// aging buckets, the due row fields and the six statement line kinds.
import { describe, expect, it } from 'vitest';

import {
  PayablesAgingQuerySchema,
  PayablesDueQuerySchema,
  VendorStatementDtoSchema,
} from './payables-aging.js';

describe('payables aging contracts', () => {
  it('C1 the aging query accepts export=1 and refuses unknown keys', () => {
    expect(PayablesAgingQuerySchema.safeParse({ export: '1' }).success).toBe(true);
    expect(PayablesAgingQuerySchema.safeParse({ export: '2' }).success).toBe(false);
    expect(PayablesAgingQuerySchema.safeParse({ foo: 'x' }).success).toBe(false);
  });

  it('C2 the due query defaults limit 25 and offset 0', () => {
    const parsed = PayablesDueQuerySchema.parse({});
    expect(parsed.limit).toBe(25);
    expect(parsed.offset).toBe(0);
    expect(PayablesDueQuerySchema.safeParse({ limit: '101' }).success).toBe(false);
  });

  it('C3 a statement line kind outside the six is refused', () => {
    const statement = {
      vendor: { id: '11111111-1111-4111-8111-111111111111', name: 'A Co' },
      from: '2026-11-01',
      to: '2026-12-05',
      currency: 'NPR',
      opening: '0.00',
      closing: '0.00',
      advanceBalance: '0.00',
      lines: [
        {
          date: '2026-11-01',
          kind: 'refund',
          number: null,
          debit: '0.00',
          credit: '0.00',
          balance: '0.00',
        },
      ],
    };
    expect(VendorStatementDtoSchema.safeParse(statement).success).toBe(false);
    expect(
      VendorStatementDtoSchema.safeParse({
        ...statement,
        lines: [{ ...statement.lines[0], kind: 'payment' }],
      }).success,
    ).toBe(true);
  });
});
