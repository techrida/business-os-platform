import { describe, expect, it } from 'vitest';

import {
  canTransitionStockCount,
  CreateStockCountBodySchema,
  STOCK_COUNT_SCOPE_KINDS,
  STOCK_COUNT_STATUSES,
  STOCK_COUNT_STATUS_LABEL,
  StockCountScopeSchema,
} from './counts.js';

describe('stock count contracts', () => {
  it('lists statuses and scope kinds and walks the state machine', () => {
    expect(STOCK_COUNT_STATUSES).toHaveLength(6);
    expect(STOCK_COUNT_SCOPE_KINDS).toHaveLength(3);
    expect(canTransitionStockCount('draft', 'counting')).toBe(true);
    expect(canTransitionStockCount('submitted', 'adjusting')).toBe(true);
    expect(canTransitionStockCount('closed', 'counting')).toBe(false);
    expect(canTransitionStockCount('submitted', 'cancelled')).toBe(false);
    expect(StockCountScopeSchema.safeParse({ kind: 'locations', locationIds: [] }).success).toBe(
      false,
    );
    expect(
      CreateStockCountBodySchema.safeParse({
        warehouseId: '00000000-0000-4000-8000-000000000001',
        scope: { kind: 'all' },
        blind: true,
        extra: 'refused',
      }).success,
    ).toBe(false);
    for (const status of STOCK_COUNT_STATUSES) {
      expect(STOCK_COUNT_STATUS_LABEL[status]).toBeTruthy();
    }
  });
});
