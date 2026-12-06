import { describe, expect, it } from 'vitest';

import { AmendPurchaseOrderBodySchema, IssuePurchaseOrderBodySchema } from '../procurement.js';
import { PoRemainingValueSchema, PoTermsTextSchema } from './po-terms.js';

describe('po terms', () => {
  it('trims terms, caps them at 10000 and keeps money as strings', () => {
    expect(PoTermsTextSchema.parse('  Net 30  ')).toBe('Net 30');
    expect(PoTermsTextSchema.safeParse('x'.repeat(10001)).success).toBe(false);

    const remaining = {
      currency: 'NPR',
      orderedTotal: '565.00',
      receivedValue: '226.00',
      remainingValue: '339.00',
    };
    expect(PoRemainingValueSchema.parse(remaining)).toEqual(remaining);
    expect(PoRemainingValueSchema.safeParse({ ...remaining, extra: 1 }).success).toBe(false);

    expect(
      AmendPurchaseOrderBodySchema.parse({ reason: 'r', lines: [], termsText: ' New ' }).termsText,
    ).toBe('New');
    expect(IssuePurchaseOrderBodySchema.parse({ termsText: 'Deliver to Teku' }).termsText).toBe(
      'Deliver to Teku',
    );
  });
});
