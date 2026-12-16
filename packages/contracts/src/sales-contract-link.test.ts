import { describe, expect, it } from 'vitest';

import { SalesOrderDetailSchema } from './sales.js';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const at = '2026-11-09T04:15:00+05:45';
const npr = { amountNpr: '1130.00', rate: '1', rateSource: 'NRB', rateDate: '2026-11-09' };
const orderTotals = {
  subtotal: '1000.00',
  discountAmount: '0.00',
  taxableAmount: '1000.00',
  taxAmount: '130.00',
  total: '1130.00',
};
const order = {
  id: id(1),
  number: 'SO-2083/84-00001',
  fiscalYear: '2083/84',
  customerId: id(2),
  quotationId: id(3),
  quotationVersionId: id(4),
  status: 'confirmed',
  currency: 'NPR',
  totals: orderTotals,
  npr,
  creditDays: 30,
  confirmedAt: at,
  version: 1,
  createdAt: at,
  updatedAt: at,
};
const scheduleLine = {
  id: id(10),
  salesOrderId: id(1),
  seq: 1,
  label: 'Advance 60%',
  trigger: 'advance',
  percent: '60',
  amount: '678.00',
  status: 'billable',
  billableEvidenceDocumentId: null,
  billableMarkedAt: null,
  invoiceId: null,
};
const detail = {
  order,
  lines: [
    {
      lineNo: 1,
      catalogItemId: null,
      description: 'Setup',
      uom: 'job',
      quantity: '1',
      unitPrice: '1000.00',
      taxCodeId: id(5),
      gross: '1000.00',
      discountAlloc: '0.00',
      taxable: '1000.00',
    },
  ],
  schedule: [scheduleLine],
  evidence: [{ documentId: id(6), kind: 'purchase_order' }],
  deliveryReleased: false,
};

describe('sales order contract link', () => {
  it('the order detail carries its contract', () => {
    expect(SalesOrderDetailSchema.safeParse(detail).success).toBe(true);
    expect(SalesOrderDetailSchema.safeParse({ ...detail, contract: null }).success).toBe(true);
    expect(
      SalesOrderDetailSchema.safeParse({
        ...detail,
        contract: { id: id(7), number: 'CON-2083-0001', status: 'active' },
      }).success,
    ).toBe(true);
    expect(
      SalesOrderDetailSchema.safeParse({
        ...detail,
        contract: { id: id(7), number: 'CON-2083-0001', status: 'signed' },
      }).success,
    ).toBe(false);
  });
});
