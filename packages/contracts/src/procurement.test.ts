// S25: a purchase request line and a purchase order amendment line may name a catalogue item (migration 0755).
import { describe, expect, it } from 'vitest';

import { AmendPurchaseOrderBodySchema, PurchaseRequestLineBodySchema } from './procurement.js';

const ITEM = '9b2f1d7a-3c4e-4f5a-8b6c-7d8e9f0a1b2c';

describe('item links on purchase lines (S25)', () => {
  it('accepts an item id on request and amendment lines', () => {
    const requestLine = {
      description: 'Laptop',
      uom: 'pcs',
      quantity: '1',
      estimatedUnitPrice: '1',
      itemId: ITEM,
    };
    expect(PurchaseRequestLineBodySchema.parse(requestLine)).toEqual(requestLine);
    expect(PurchaseRequestLineBodySchema.safeParse({ ...requestLine, itemId: 'x' }).success).toBe(
      false,
    );
    expect(PurchaseRequestLineBodySchema.safeParse({ ...requestLine, itemId: null }).success).toBe(
      false,
    );

    const amend = (itemId: string | null) =>
      AmendPurchaseOrderBodySchema.safeParse({
        reason: 'Link the item',
        lines: [{ poLineId: ITEM, itemId }],
      });
    expect(amend(ITEM).success).toBe(true);
    expect(amend(null)).toMatchObject({ success: true, data: { lines: [{ itemId: null }] } });
  });
});
