// Unit tests of the vendor bill NPR split behind the posting components (P7 unit F07, section 11, tests B1 to B3).
// Creditable VAT goes to input VAT, every other VAT to the expense line, and a foreign bill's NPR lines net to its
// frozen payable. The payable is derived here with the public `toNpr`, never copied from a production constant.
import { Dec, toNpr } from '@bos/money-rules';
import { describe, expect, it } from 'vitest';

import { billComponentAmounts, type BillLineInput } from './bill-npr';

const line = (over: Partial<BillLineInput>): BillLineInput => ({
  lineId: 'line-1',
  accountId: 'account-1',
  projectId: null,
  costCenterId: null,
  taxCodeId: 'tax-1',
  withholdingCodeId: null,
  net: '0.00',
  vat: '0.00',
  creditable: true,
  tds: '0.00',
  ...over,
});

const two = (value: Dec): string => value.toFixed(2);

describe('billComponentAmounts', () => {
  it('B1 creditable VAT goes to input VAT, other VAT to the expense', () => {
    const amounts = billComponentAmounts({
      currency: 'NPR',
      fxRate: '1',
      payableTotalNpr: '2260.00',
      tdsTotal: '0.00',
      lines: [
        line({ lineId: 'line-1', taxCodeId: 'tax-creditable', net: '1000.00', vat: '130.00' }),
        line({
          lineId: 'line-2',
          taxCodeId: 'tax-non-creditable',
          net: '1000.00',
          vat: '130.00',
          creditable: false,
        }),
      ],
    });
    const creditable = amounts[0]!;
    const other = amounts[1]!;
    expect(two(creditable.vatInput)).toBe('130.00');
    expect(two(creditable.expense)).toBe('1000.00');
    expect(two(other.vatInput)).toBe('0.00');
    expect(two(other.expense)).toBe('1130.00');
  });

  it("B2 a USD bill's NPR lines net to the payable NPR", () => {
    const rate = '133.47';
    const lines = [
      line({
        lineId: 'line-1',
        taxCodeId: 'tax-creditable',
        net: '1000.00',
        vat: '130.00',
        tds: '15.00',
        withholdingCodeId: 'wht-1',
      }),
      line({
        lineId: 'line-2',
        taxCodeId: 'tax-non-creditable',
        net: '500.00',
        vat: '65.00',
        creditable: false,
        tds: '7.50',
        withholdingCodeId: 'wht-1',
      }),
    ];
    // Payable in the document currency: (net + VAT) for every line, less every line's TDS.
    const payable = new Dec('1000.00')
      .plus('130.00')
      .minus('15.00')
      .plus('500.00')
      .plus('65.00')
      .minus('7.50');
    const payableTotalNpr = two(toNpr(payable, 'USD', rate));

    const amounts = billComponentAmounts({
      currency: 'USD',
      fxRate: rate,
      payableTotalNpr,
      tdsTotal: '22.50',
      lines,
    });
    const netNpr = amounts.reduce(
      (sum, row) => sum.plus(row.expenseNpr).plus(row.vatInputNpr).minus(row.tdsNpr),
      new Dec(0),
    );
    expect(two(netNpr)).toBe(payableTotalNpr);
  });

  it("B3 an NPR bill's NPR equals its amounts", () => {
    const amounts = billComponentAmounts({
      currency: 'NPR',
      fxRate: '1',
      payableTotalNpr: '1680.00',
      tdsTotal: '15.00',
      lines: [
        line({ net: '1000.00', vat: '130.00', tds: '15.00', withholdingCodeId: 'wht-1' }),
        line({ lineId: 'line-2', net: '500.00', vat: '65.00', creditable: false }),
      ],
    });
    for (const row of amounts) {
      expect(two(row.expenseNpr)).toBe(two(row.expense));
      expect(two(row.vatInputNpr)).toBe(two(row.vatInput));
      expect(two(row.tdsNpr)).toBe(two(row.tds));
    }
  });
});
