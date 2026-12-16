import { describe, expect, it } from 'vitest';

import { VendorBillLineBodySchema } from '../payables.js';
import { BillLineStockMatchSchema, POSTED_BILL_STATUSES } from './stock-match.js';

describe('stock match contracts', () => {
  it('K1 parses the stock split and lets a bill line leave its account out', () => {
    expect(
      BillLineStockMatchSchema.parse({
        stockMatched: true,
        stockMatch: {
          grniClearedNpr: '100.00',
          varianceToStockNpr: '-5.00',
          varianceToPpvNpr: '0.00',
        },
      }),
    ).toEqual({
      stockMatched: true,
      stockMatch: {
        grniClearedNpr: '100.00',
        varianceToStockNpr: '-5.00',
        varianceToPpvNpr: '0.00',
      },
    });
    expect(BillLineStockMatchSchema.parse({ stockMatched: false, stockMatch: null })).toEqual({
      stockMatched: false,
      stockMatch: null,
    });
    expect(
      BillLineStockMatchSchema.safeParse({
        stockMatched: true,
        stockMatch: {
          grniClearedNpr: '-1.00',
          varianceToStockNpr: '0.00',
          varianceToPpvNpr: '0.00',
        },
      }).success,
    ).toBe(false);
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
