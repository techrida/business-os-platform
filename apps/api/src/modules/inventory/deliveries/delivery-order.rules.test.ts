// Unit test of the delivery order rules. No database.
// Run: pnpm --filter @bos/api exec vitest run src/modules/inventory/deliveries/delivery-order.rules.test.ts
import { describe, expect, it } from 'vitest';

import { deliveryCan, isOverDeliveryError, remainingQuantity } from './delivery-order.rules';

describe('remaining quantity, allowed actions and the over-delivery error', () => {
  it('takes planned and dispatched off the ordered quantity, never below zero', () => {
    expect(remainingQuantity('10', '4', '3')).toBe('3.0000');
    expect(remainingQuantity('10', '8', '3')).toBe('0.0000');
  });

  it('allows edit, reserve and cancel on a draft, and nothing without the permission', () => {
    expect(deliveryCan('draft', true)).toEqual({
      edit: true,
      reserve: true,
      release: false,
      cancel: true,
      dispatch: false,
      acknowledge: false,
      openReturn: false,
    });
    expect(deliveryCan('reserved', false)).toEqual({
      edit: false,
      reserve: false,
      release: false,
      cancel: false,
      dispatch: false,
      acknowledge: false,
      openReturn: false,
    });
  });

  it('matches only the over-delivery constraint', () => {
    expect(
      isOverDeliveryError({
        cause: { code: '23514', constraint: 'delivery_order_lines_over_delivery' },
      }),
    ).toBe(true);
    expect(
      isOverDeliveryError({
        cause: { code: '23514', constraint: 'stock_balances_quantity_check' },
      }),
    ).toBe(false);
    expect(
      isOverDeliveryError({
        cause: { code: '23503', constraint: 'delivery_order_lines_over_delivery' },
      }),
    ).toBe(false);
  });
});
