import { describe, expect, it } from 'vitest';

import {
  CreateVendorReturnBodySchema,
  SettleVendorReturnBodySchema,
  VendorReturnSourceQuerySchema,
  canTransitionVendorReturn,
} from './vendor-returns.js';

const guid = '00000000-0000-4000-8000-000000000001';

describe('vendor return contracts', () => {
  it('walks the vendor state machine and needs exactly one settlement', () => {
    expect(canTransitionVendorReturn('draft', 'dispatched')).toBe(true);
    expect(canTransitionVendorReturn('dispatched', 'draft')).toBe(false);
    expect(canTransitionVendorReturn('settled', 'cancelled')).toBe(false);

    expect(
      SettleVendorReturnBodySchema.safeParse({
        creditDocumentId: guid,
        replacementReceiptId: guid,
        expectedVersion: 1,
      }).success,
    ).toBe(false);
    expect(SettleVendorReturnBodySchema.safeParse({ expectedVersion: 1 }).success).toBe(false);
    expect(
      SettleVendorReturnBodySchema.safeParse({ creditDocumentId: guid, expectedVersion: 1 })
        .success,
    ).toBe(true);
    expect(
      SettleVendorReturnBodySchema.safeParse({ replacementReceiptId: guid, expectedVersion: 1 })
        .success,
    ).toBe(true);

    expect(
      CreateVendorReturnBodySchema.safeParse({
        purchaseOrderId: guid,
        warehouseId: guid,
        reason: 'Wrong colour',
        lines: [],
      }).success,
    ).toBe(false);
    expect(
      CreateVendorReturnBodySchema.safeParse({
        purchaseOrderId: guid,
        warehouseId: guid,
        reason: 'Wrong colour',
        lines: [{ receiptLineId: guid, locationId: guid, quantity: '1' }],
        extra: true,
      }).success,
    ).toBe(false);

    expect(
      VendorReturnSourceQuerySchema.safeParse({ receiptId: guid, returnLineId: guid }).success,
    ).toBe(false);
    expect(VendorReturnSourceQuerySchema.safeParse({}).success).toBe(false);
  });
});
