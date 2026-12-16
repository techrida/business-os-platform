import { describe, expect, it } from 'vitest';

import type { BillLineInput } from '../../gl/loaders/bill-npr';
import {
  allocateFifo,
  vatReturnFigures,
  type VatPurchaseDoc,
  type VatSalesDoc,
} from './vat-figures';

const sales = (overrides: Partial<VatSalesDoc> = {}): VatSalesDoc => ({
  kind: 'tax_invoice',
  taxable: '1000.00',
  vat: '130.00',
  exempt: '0.00',
  zeroRated: '0.00',
  fxRate: '1',
  amountNpr: '1130.00',
  ...overrides,
});

const line = (overrides: Partial<BillLineInput> = {}): BillLineInput => ({
  lineId: '11111111-1111-4111-8111-111111111111',
  accountId: null,
  projectId: null,
  costCenterId: null,
  taxCodeId: '22222222-2222-4222-8222-222222222222',
  withholdingCodeId: null,
  net: '1000.00',
  vat: '130.00',
  creditable: true,
  tds: '0.00',
  ...overrides,
});

const purchase = (
  lines: readonly BillLineInput[],
  overrides: Partial<VatPurchaseDoc> = {},
): VatPurchaseDoc => ({
  kind: 'bill',
  currency: 'NPR',
  fxRate: '1',
  payableTotalNpr: '1130.00',
  tdsTotal: '0.00',
  lines,
  ...overrides,
});

describe('V1 sales figures equal the register NPR columns', () => {
  it('sums allocateNprBuckets per document and counts credit notes negative', () => {
    const input: VatSalesDoc[] = [
      sales(),
      sales({
        taxable: '100.00',
        vat: '13.00',
        exempt: '10.00',
        fxRate: '133.50',
        amountNpr: '16550.70',
      }),
      sales({
        kind: 'credit_note',
        taxable: '200.00',
        vat: '26.00',
        amountNpr: '226.00',
      }),
    ];
    const figures = vatReturnFigures({ sales: input, purchases: [], broughtForwardNpr: '0.00' });
    expect(figures.salesTaxableNpr).toBe('14280.20');
    expect(figures.outputVatNpr).toBe('1839.50');
    expect(figures.salesExemptNpr).toBe('1335.00');
    expect(figures.creditNotesVatNpr).toBe('26.00');
  });

  it('counts a debit note VAT in debitNotesVatNpr and keeps it inside output VAT', () => {
    const figures = vatReturnFigures({
      sales: [sales({ kind: 'debit_note', taxable: '40.00', vat: '5.20', amountNpr: '45.20' })],
      purchases: [],
      broughtForwardNpr: '0.00',
    });
    expect(figures.debitNotesVatNpr).toBe('5.20');
    expect(figures.outputVatNpr).toBe('5.20');
  });
});
