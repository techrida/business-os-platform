import { describe, expect, it } from 'vitest';

import {
  StockValuationDtoSchema,
  StartStockValuationBodySchema,
} from '../index.js';
import {
  StockValuationDtoSchema as LocalStockValuationDtoSchema,
  StartStockValuationBodySchema as LocalStartStockValuationBodySchema,
} from './stock-valuation.js';

describe('stock valuation contracts', () => {
  it('K1 the start body needs a version and a date', () => {
    expect(LocalStartStockValuationBodySchema.safeParse({ startDate: '2026-11-01' }).success).toBe(
      false,
    );
    expect(
      LocalStartStockValuationBodySchema.safeParse({
        expectedVersion: 1,
        startDate: '2026-02-30',
      }).success,
    ).toBe(false);
    expect(
      LocalStartStockValuationBodySchema.safeParse({
        expectedVersion: 1,
        startDate: '2026-11-01',
        extra: true,
      }).success,
    ).toBe(false);
    expect(
      LocalStockValuationDtoSchema.parse({
        startDate: null,
        available: false,
        categoriesMissingLinks: [],
        version: 1,
      }),
    ).toEqual({ startDate: null, available: false, categoriesMissingLinks: [], version: 1 });
    expect(StockValuationDtoSchema).toBe(LocalStockValuationDtoSchema);
    expect(StartStockValuationBodySchema).toBe(LocalStartStockValuationBodySchema);
  });
});
