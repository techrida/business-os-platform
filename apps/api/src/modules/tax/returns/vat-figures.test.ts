import { Dec } from '@bos/money-rules';
import { describe, expect, it } from 'vitest';

import type { BillLineInput } from '../../gl/loaders/bill-npr';
import { allocateNprBuckets } from '../../invoices/invoice-vat-npr-allocation';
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
    const sums = { taxable: new Dec(0), vat: new Dec(0), exempt: new Dec(0) };
    for (const doc of input) {
      const [t, v, e] = allocateNprBuckets(
        [doc.taxable, doc.vat, doc.exempt, doc.zeroRated].map((x) => new Dec(x)),
        new Dec(doc.fxRate),
        new Dec(doc.amountNpr),
      ) as [Dec, Dec, Dec, Dec];
      const sign = doc.kind === 'credit_note' ? -1 : 1;
      sums.taxable = sums.taxable.plus(t.times(sign));
      sums.vat = sums.vat.plus(v.times(sign));
      sums.exempt = sums.exempt.plus(e.times(sign));
    }
    expect(figures.salesTaxableNpr).toBe(sums.taxable.toFixed(2));
    expect(figures.outputVatNpr).toBe(sums.vat.toFixed(2));
    expect(figures.salesExemptNpr).toBe(sums.exempt.toFixed(2));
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

describe('V2 purchases split creditable and non-creditable lines and count credit notes negative', () => {
  it('splits creditable and non-creditable lines and counts credit notes negative', () => {
    const figures = vatReturnFigures({
      sales: [],
      purchases: [
        purchase([
          line(),
          line({
            lineId: '33333333-3333-4333-8333-333333333333',
            net: '500.00',
            vat: '65.00',
            creditable: false,
          }),
        ]),
        purchase([line({ net: '100.00', vat: '13.00' })], {
          kind: 'vendor_credit_note',
          payableTotalNpr: '113.00',
        }),
      ],
      broughtForwardNpr: '0.00',
    });
    expect(figures.purchasesTaxableNpr).toBe('900.00');
    expect(figures.inputVatNpr).toBe('117.00');
    expect(figures.purchasesExemptNpr).toBe('565.00');
    expect(figures.importsTaxableNpr).toBe('0.00');
  });
});

describe('V3 the credit brought forward lowers the amount payable and a credit is carried forward', () => {
  it('lowers the amount payable, then carries the credit forward', () => {
    const first = vatReturnFigures({
      sales: [sales({ vat: '130.00', amountNpr: '1130.00' })],
      purchases: [
        purchase([line({ net: '900.00', vat: '117.00' })], { payableTotalNpr: '1017.00' }),
      ],
      broughtForwardNpr: '20.00',
    });
    expect(first.netPayableNpr).toBe('0.00');
    expect(first.carryForwardNpr).toBe('7.00');

    const second = vatReturnFigures({
      sales: [sales({ taxable: '769.23', vat: '100.00', amountNpr: '869.23' })],
      purchases: [
        purchase([line({ net: '1153.85', vat: '150.00' })], { payableTotalNpr: '1303.85' }),
      ],
      broughtForwardNpr: '0.00',
    });
    expect(second.netPayableNpr).toBe('0.00');
    expect(second.carryForwardNpr).toBe('50.00');

    const third = vatReturnFigures({
      sales: [sales({ taxable: '1538.46', vat: '200.00', amountNpr: '1738.46' })],
      purchases: [purchase([line({ net: '384.62', vat: '50.00' })], { payableTotalNpr: '434.62' })],
      broughtForwardNpr: '30.00',
    });
    expect(third.netPayableNpr).toBe('120.00');
    expect(third.carryForwardNpr).toBe('0.00');
  });
});

describe('V4 allocateFifo hands out in order and skips negative dues', () => {
  it('hands out in order and skips negative dues', () => {
    expect(allocateFifo('150.00', ['100.00', '-20.00', '80.00', '10.00'])).toEqual([
      '100.00',
      '0.00',
      '50.00',
      '0.00',
    ]);
  });
});
