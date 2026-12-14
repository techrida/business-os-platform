import { describe, expect, it } from 'vitest';

import { CreateVendorBillBodySchema } from './payables.js';

const VENDOR = '11111111-1111-4111-8111-111111111111';
const DOC = '22222222-2222-4222-8222-222222222222';
const ACCOUNT = '33333333-3333-4333-8333-333333333333';
const TAX = '44444444-4444-4444-8444-444444444444';
const BILL = '55555555-5555-4555-8555-555555555555';
const PO = '66666666-6666-4666-8666-666666666666';
const POLINE = '77777777-7777-4777-8777-777777777777';

const baseLine = {
  accountId: ACCOUNT,
  quantity: '1',
  unitPrice: '100.00',
  taxCodeId: TAX,
};

const baseBill = {
  vendorPartyId: VENDOR,
  vendorInvoiceNo: 'INV-1',
  invoiceDate: '2026-11-09',
  currency: 'NPR' as const,
  documentId: DOC,
  lines: [baseLine],
};

describe('CreateVendorBillBodySchema', () => {
  it.each([
    {
      name: 'credit note without creditsBillId fails at creditsBillId',
      body: { ...baseBill, kind: 'vendor_credit_note' },
      path: ['creditsBillId'],
    },
    {
      name: 'credit note with purchaseOrderId fails at purchaseOrderId',
      body: { ...baseBill, kind: 'vendor_credit_note', creditsBillId: BILL, purchaseOrderId: PO },
      path: ['purchaseOrderId'],
    },
    {
      name: 'credit note line with poLineId fails at lines.0',
      body: {
        ...baseBill,
        kind: 'vendor_credit_note',
        creditsBillId: BILL,
        lines: [{ ...baseLine, poLineId: POLINE }],
      },
      path: ['lines', 0],
    },
    {
      name: 'bill with creditsBillId fails at creditsBillId',
      body: { ...baseBill, kind: 'bill', creditsBillId: BILL },
      path: ['creditsBillId'],
    },
  ])('the bill body rules: $name', ({ body, path }) => {
    const parsed = CreateVendorBillBodySchema.safeParse(body);
    expect(parsed.success).toBe(false);
    if (parsed.success) return;
    expect(
      parsed.error.issues.some((issue) => JSON.stringify(issue.path) === JSON.stringify(path)),
    ).toBe(true);
  });

  it('the bill body rules: parses a USD bill with fxRate and a valid credit note', () => {
    const usd = CreateVendorBillBodySchema.safeParse({
      ...baseBill,
      currency: 'USD',
      fxRate: '133.25',
      fxSource: 'Nepal Rastra Bank',
      fxDate: '2026-11-09',
    });
    expect(usd.success).toBe(true);

    const creditNote = CreateVendorBillBodySchema.safeParse({
      ...baseBill,
      kind: 'vendor_credit_note',
      creditsBillId: BILL,
    });
    expect(creditNote.success).toBe(true);
  });
});
