import { describe, expect, it } from 'vitest';

import {
  STOCK_MOVEMENT_SOURCE_TYPES,
  STOCK_MOVEMENT_TYPES,
  SignedQuantityString,
  StockQuantityString,
} from './stock.js';

describe('stock contracts', () => {
  it('lists the twelve movement types and seven source types, and parses stock quantities', () => {
    expect(STOCK_MOVEMENT_TYPES).toHaveLength(12);
    expect(STOCK_MOVEMENT_SOURCE_TYPES).toHaveLength(7);
    expect(SignedQuantityString.safeParse('-1.5').success).toBe(true);
    expect(SignedQuantityString.safeParse('0').success).toBe(true);
    expect(SignedQuantityString.safeParse('1.12345').success).toBe(false);
    expect(StockQuantityString.safeParse('0').success).toBe(true);
    expect(StockQuantityString.safeParse('-1').success).toBe(false);
  });
});
