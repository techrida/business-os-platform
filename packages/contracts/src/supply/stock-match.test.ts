import { describe, expect, it } from 'vitest';

import { VendorBillLineBodySchema } from '../payables.js';
import { POSTED_BILL_STATUSES } from './stock-match.js';

describe('stock match contracts', () => {
  it('K1 lets a bill line leave its account out and lists posted bill statuses', () => {
    expect(
      VendorBillLineBodySchema.safeParse({
        quantity: '1',
        unitPrice: '100.00',
        taxCodeId: '00000000-0000-4000-8000-000000000001',
      }).success,
    ).toBe(true);
    expect(POSTED_BILL_STATUSES).toEqual(['approved', 'partially_paid', 'paid']);
  });
});
