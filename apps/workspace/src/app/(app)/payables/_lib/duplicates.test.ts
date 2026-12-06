import { describe, expect, it } from 'vitest';

import { duplicateText, HIDDEN_BILL_NOTICE } from './duplicates';

const BILL = '11111111-1111-4111-8111-111111111111';
const hidden = {
  kind: 'bill' as const,
  id: BILL,
  number: null,
  vendorInvoiceNo: 'INV-88',
  status: 'hidden',
  amount: null,
  currency: null,
  at: '2026-11-08T05:45:00.000Z',
  readable: false,
};

describe('duplicateText', () => {
  it('says only that a bill exists when the caller may not open it', () => {
    expect(duplicateText(hidden)).toBe(HIDDEN_BILL_NOTICE);
    expect(
      duplicateText({
        ...hidden,
        readable: true,
        number: 'BILL-2083/84-00005',
        amount: '1130.00',
        currency: 'NPR',
      }),
    ).toMatch(/^Bill BILL-2083\/84-00005, invoice INV-88 \(/);
  });
});
