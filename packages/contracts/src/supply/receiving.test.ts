import { describe, expect, it } from 'vitest';

import { ConfirmReceiptBodySchema, ReceiptLineBodySchema } from '../procurement.js';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

describe('goods receipt stock contracts', () => {
  it('takes batches up to 100 and a location on a receipt line', () => {
    const line = {
      poLineId: id(1),
      quantity: '2',
      locationId: id(2),
      batches: [{ batchNo: 'B-1', quantity: '2', expiryOn: '2027-06-30' }],
    };
    expect(ReceiptLineBodySchema.safeParse(line).success).toBe(true);
    expect(
      ReceiptLineBodySchema.safeParse({
        ...line,
        batches: Array.from({ length: 100 }, (_, i) => ({ batchNo: `B-${i}`, quantity: '0.02' })),
      }).success,
    ).toBe(true);

    for (const batch of [
      { batchNo: '', quantity: '2' },
      { batchNo: 'x'.repeat(101), quantity: '2' },
      { batchNo: 'B-1', quantity: '0' },
      { batchNo: 'B-1', quantity: '2', extra: true },
    ]) {
      expect(ReceiptLineBodySchema.safeParse({ ...line, batches: [batch] }).success).toBe(false);
    }
    expect(
      ReceiptLineBodySchema.safeParse({
        ...line,
        batches: Array.from({ length: 101 }, (_, i) => ({ batchNo: `B-${i}`, quantity: '1' })),
      }).success,
    ).toBe(false);

    const receipt = {
      purchaseOrderId: id(3),
      kind: 'goods',
      receivedAt: '2026-12-14',
      warehouseId: id(4),
      deliveryNoticeId: id(5),
      lines: [line],
    };
    expect(ConfirmReceiptBodySchema.safeParse(receipt).success).toBe(true);
    expect(ConfirmReceiptBodySchema.safeParse({ ...receipt, warehouseId: 'x' }).success).toBe(
      false,
    );
  });
});
