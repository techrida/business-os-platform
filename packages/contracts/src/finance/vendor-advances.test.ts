// Contract shapes for P7 unit F13 (Vendor advances).
import { randomUUID } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { RequestPaymentBodySchema } from '../payables.js';
import { ApplyVendorAdvanceBodySchema, PayoutLineInputSchema } from './payouts.js';

const id = () => randomUUID();

describe('vendor advance contracts', () => {
  it('C1 an advance names an amount and no open item', () => {
    const base = {
      vendorPartyId: id(),
      paymentType: 'advance',
      purchaseOrderId: id(),
      currency: 'NPR',
      fromBankAccountId: id(),
      allocations: [],
    };
    expect(RequestPaymentBodySchema.safeParse({ ...base, advanceAmount: '100.00' }).success).toBe(
      true,
    );
    const withAllocation = RequestPaymentBodySchema.safeParse({
      ...base,
      advanceAmount: '100.00',
      allocations: [{ openItemId: id(), amount: '100.00' }],
    });
    expect(withAllocation.success).toBe(false);
    if (!withAllocation.success)
      expect(withAllocation.error.issues[0]?.path).toContain('allocations');
    expect(RequestPaymentBodySchema.safeParse(base).success).toBe(false);
  });

  it('C2 a settlement still needs at least one open item and no advance amount', () => {
    const base = {
      vendorPartyId: id(),
      paymentType: 'settlement',
      currency: 'NPR',
      fromBankAccountId: id(),
    };
    expect(RequestPaymentBodySchema.safeParse({ ...base, allocations: [] }).success).toBe(false);
    expect(
      RequestPaymentBodySchema.safeParse({
        ...base,
        allocations: [{ openItemId: id(), amount: '100.00' }],
        advanceAmount: '100.00',
      }).success,
    ).toBe(false);
  });

  it('C3 the apply body needs a positive amount', () => {
    const billOpenItemId = id();
    expect(
      ApplyVendorAdvanceBodySchema.safeParse({ billOpenItemId, amount: '10.00' }).success,
    ).toBe(true);
    expect(ApplyVendorAdvanceBodySchema.safeParse({ billOpenItemId, amount: '0' }).success).toBe(
      false,
    );
    expect(ApplyVendorAdvanceBodySchema.safeParse({ billOpenItemId, amount: '-1' }).success).toBe(
      false,
    );
  });

  it('C4 payout lines accept the advance kind', () => {
    expect(
      PayoutLineInputSchema.safeParse({ sourceKind: 'advance', amount: '10.00' }).success,
    ).toBe(true);
  });
});
