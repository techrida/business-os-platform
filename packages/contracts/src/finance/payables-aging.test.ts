import { describe, expect, it } from 'vitest';

import {
  PayablesAgingQuerySchema,
  PayablesDueQuerySchema,
  VendorStatementDtoSchema,
} from './payables-aging.js';

describe('payables reporting contracts', () => {
  it('the aging query accepts export=1 and refuses unknown keys', () => {
    expect(PayablesAgingQuerySchema.parse({ export: '1' })).toEqual({ export: '1' });
    expect(PayablesAgingQuerySchema.safeParse({ export: '2' }).success).toBe(false);
    expect(PayablesAgingQuerySchema.safeParse({ foo: 'x' }).success).toBe(false);
  });
  it('the due query defaults limit 25 and offset 0', () => {
    expect(PayablesDueQuerySchema.parse({})).toEqual({ limit: 25, offset: 0 });
    expect(PayablesDueQuerySchema.safeParse({ limit: '101' }).success).toBe(false);
  });
  it('a statement line kind outside the six is refused', () => {
    const line = VendorStatementDtoSchema.shape.lines.element;
    const valid = {
      date: '2026-12-05',
      kind: 'payment',
      number: null,
      debit: '1.00',
      credit: '0.00',
      balance: '0.00',
    };
    expect(line.safeParse(valid).success).toBe(true);
    expect(line.safeParse({ ...valid, kind: 'refund' }).success).toBe(false);
  });
});
