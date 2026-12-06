import { describe, expect, it } from 'vitest';

import {
  sortBalanceKeys,
  STOCK_LOCK_ORDER,
  stockBalanceLockKey,
  stockItemCostLockKey,
} from './stock-lock-order';

describe('stock lock order', () => {
  it('sorts balance locks and keeps the stock ranks before the subledger', () => {
    expect(STOCK_LOCK_ORDER).toEqual([
      'sales_order',
      'purchase_order',
      'stock_document',
      'stock_balance',
      'stock_serial',
      'stock_item_cost',
    ]);
    expect(
      sortBalanceKeys([
        { itemId: 'B', locationId: 'L2', batchId: null },
        { itemId: 'A', locationId: 'L1', batchId: 'x' },
        { itemId: 'A', locationId: 'L1', batchId: null },
        { itemId: 'B', locationId: 'L2', batchId: null },
      ]),
    ).toEqual([
      { itemId: 'a', locationId: 'l1', batchId: null },
      { itemId: 'a', locationId: 'l1', batchId: 'x' },
      { itemId: 'b', locationId: 'l2', batchId: null },
    ]);
    const scope = { tenantId: 't', organizationId: 'o' };
    expect(stockBalanceLockKey(scope, { itemId: 'i', locationId: 'l', batchId: null })).toBe(
      'stock_balance:t:o:i:l:-',
    );
    expect(stockItemCostLockKey(scope, 'i')).toBe('stock_item_cost:t:o:i');
  });
});
