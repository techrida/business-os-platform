// Unit tests of the invoice NPR split behind the posting components (P7 unit F07, section 11, tests V1 to V4).
// The expected VAT is the sales VAT register's own split, computed here with the public `allocateNprBuckets`.
import { Dec, toNpr } from '@bos/money-rules';
import { describe, expect, it } from 'vitest';

import { allocateNprBuckets } from '../../invoices/invoice-vat-npr-allocation';
import { invoiceComponentAmounts, type InvoiceAmountsInput } from './invoice-npr';

const ROW = {
  taxable: '1234.57',
  vat: '160.49',
  exempt: '10.00',
  zeroRated: '0.00',
  goodsNet: '1000.00',
};

/** The document total in its own currency: net plus exempt plus zero-rated plus VAT. */
const documentTotal = new Dec(ROW.taxable).plus(ROW.vat).plus(ROW.exempt).plus(ROW.zeroRated);

type Case = { currency: 'NPR' | 'INR' | 'USD'; rate: string };

const CASES: readonly Case[] = [
  { currency: 'NPR', rate: '1' },
  { currency: 'INR', rate: '1.6' },
  { currency: 'USD', rate: '133.47' },
];

function inputFor(c: Case): InvoiceAmountsInput {
  return {
    ...ROW,
    fxRate: c.rate,
    amountNpr: toNpr(documentTotal, c.currency, c.rate).toFixed(2),
  };
}

describe('invoiceComponentAmounts', () => {
  it.each(CASES)("V1 the VAT NPR equals the register's bucket in $currency", (c) => {
    const input = inputFor(c);
    const amounts = invoiceComponentAmounts(input);
    const registerVat = allocateNprBuckets(
      [ROW.taxable, ROW.vat, ROW.exempt, ROW.zeroRated].map((b) => new Dec(b)),
      new Dec(c.rate),
      new Dec(input.amountNpr),
    )[1]!;
    expect(amounts.vatNpr.toFixed(2)).toBe(registerVat.toFixed(2));
  });

  it.each(CASES)('V2 goods, services and VAT add up to the frozen NPR total in $currency', (c) => {
    const input = inputFor(c);
    const amounts = invoiceComponentAmounts(input);
    expect(amounts.goodsNpr.plus(amounts.servicesNpr).plus(amounts.vatNpr).toFixed(2)).toBe(
      new Dec(input.amountNpr).toFixed(2),
    );
  });

  it('V3 a line with no supply kind counts as services', () => {
    const amounts = invoiceComponentAmounts({
      taxable: '100.00',
      vat: '0.00',
      exempt: '0.00',
      zeroRated: '0.00',
      fxRate: '1',
      amountNpr: '100.00',
      goodsNet: '0',
    });
    expect(amounts.goodsNet.toFixed(2)).toBe('0.00');
    expect(amounts.servicesNet.toFixed(2)).toBe('100.00');
  });

  it('V4 goods lines above the document net throw', () => {
    expect(() =>
      invoiceComponentAmounts({
        taxable: '100.00',
        vat: '0.00',
        exempt: '0.00',
        zeroRated: '0.00',
        fxRate: '1',
        amountNpr: '100.00',
        goodsNet: '101.00',
      }),
    ).toThrow(RangeError);
  });
});
