import { randomUUID } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import {
  canTransitionStockAdjustment,
  CreateStockAdjustmentBodySchema,
  STOCK_ADJUSTMENT_REASON_CODES,
  STOCK_ADJUSTMENT_SOURCES,
  STOCK_ADJUSTMENT_STATUSES,
  STOCK_OPENING_CASES,
} from './adjustments.js';

describe('stock adjustment contracts', () => {
  it('lists the reasons, sources, statuses and cases and walks the state machine', () => {
    expect(STOCK_ADJUSTMENT_REASON_CODES).toHaveLength(8);
    expect(STOCK_ADJUSTMENT_SOURCES).toHaveLength(5);
    expect(STOCK_ADJUSTMENT_STATUSES).toHaveLength(5);
    expect(STOCK_OPENING_CASES).toHaveLength(4);

    expect(canTransitionStockAdjustment('draft', 'pending_approval')).toBe(true);
    expect(canTransitionStockAdjustment('approved', 'draft')).toBe(false);
    expect(canTransitionStockAdjustment('pending_approval', 'draft')).toBe(true);

    const warehouseId = randomUUID();
    const itemId = randomUUID();

    expect(
      CreateStockAdjustmentBodySchema.safeParse({
        reasonCode: 'found',
        warehouseId,
        lines: [],
      }).success,
    ).toBe(false);

    expect(
      CreateStockAdjustmentBodySchema.safeParse({
        reasonCode: 'found',
        warehouseId,
        extraKey: 'nope',
        lines: [{ itemId, quantityDelta: '1' }],
      }).success,
    ).toBe(false);

    expect(
      CreateStockAdjustmentBodySchema.safeParse({
        reasonCode: 'found',
        warehouseId,
        lines: [{ itemId, quantityDelta: '1', unitValueNpr: '10.00' }],
      }).success,
    ).toBe(true);
  });
});
