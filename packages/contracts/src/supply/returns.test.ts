import { describe, expect, it } from 'vitest';

import {
  CUSTOMER_RETURN_STATUSES,
  STOCK_RETURN_DISPOSITIONS,
  STOCK_RETURN_KINDS,
  STOCK_RETURN_STATUSES,
  VENDOR_RETURN_STATUSES,
  canTransitionCustomerReturn,
  CreateCustomerReturnBodySchema,
  DisposeStockReturnLineBodySchema,
} from './returns.js';

const guid = '00000000-0000-4000-8000-000000000001';

describe('stock return contracts', () => {
  it('lists kinds, statuses and dispositions and walks the customer state machine', () => {
    expect(STOCK_RETURN_KINDS).toHaveLength(2);
    expect(CUSTOMER_RETURN_STATUSES).toHaveLength(5);
    expect(VENDOR_RETURN_STATUSES).toHaveLength(4);
    expect(STOCK_RETURN_STATUSES).toHaveLength(7);
    expect(STOCK_RETURN_DISPOSITIONS).toHaveLength(3);

    expect(canTransitionCustomerReturn('draft', 'authorised')).toBe(true);
    expect(canTransitionCustomerReturn('received', 'draft')).toBe(false);
    expect(canTransitionCustomerReturn('authorised', 'cancelled')).toBe(true);

    expect(
      CreateCustomerReturnBodySchema.safeParse({
        deliveryOrderId: guid,
        reason: 'Damaged',
        lines: [],
      }).success,
    ).toBe(false);
    expect(
      CreateCustomerReturnBodySchema.safeParse({
        deliveryOrderId: guid,
        reason: 'Damaged',
        lines: [{ deliveryOrderLineId: guid, quantity: '1' }],
        extra: true,
      }).success,
    ).toBe(false);

    expect(
      DisposeStockReturnLineBodySchema.safeParse({
        disposition: 'sell',
        expectedVersion: 1,
      }).success,
    ).toBe(false);
  });
});
