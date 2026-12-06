// Unit tests of the RFQ line comparison maths (unit S05). Pure: no database, no Nest.
// Run: pnpm --filter @bos/api exec vitest run src/modules/procurement/sourcing/comparison/comparison.rules.test.ts
import { describe, expect, it } from 'vitest';

import {
  buildComparison,
  percentOf,
  toNpr,
  type ComparisonInput,
  type ComparisonPrLine,
  type ComparisonQuotation,
  type ComparisonQuotationLine,
} from './comparison.rules';

const RFQ = '10000000-0000-4000-8000-000000000001';
const L1 = '20000000-0000-4000-8000-000000000001';
const L2 = '20000000-0000-4000-8000-000000000002';
const Q1 = '30000000-0000-4000-8000-000000000001';
const Q2 = '30000000-0000-4000-8000-000000000002';

const prLine = (
  id: string,
  lineNo: number,
  over: Partial<ComparisonPrLine> = {},
): ComparisonPrLine => ({
  id,
  lineNo,
  description: `Line ${lineNo}`,
  uom: 'pcs',
  quantity: '2',
  estimatedUnitPrice: '50000.00',
  estimatedAmount: '100000.00',
  ...over,
});

const quote = (id: string, over: Partial<ComparisonQuotation> = {}): ComparisonQuotation => ({
  id,
  vendorId: id.replace(/^3/, '4'),
  vendorName: `Vendor ${id.slice(-1)}`,
  revisionNo: 1,
  currency: 'NPR',
  fxRate: '1',
  subtotal: '100000.00',
  totalNpr: '113000.00',
  deliveryDays: 7,
  warranty: null,
  terms: null,
  ...over,
});

const qline = (
  vendorQuotationId: string,
  prLineId: string,
  gross: string,
  unitPrice = gross,
  quantity = '2',
): ComparisonQuotationLine => ({ vendorQuotationId, prLineId, quantity, unitPrice, gross });

/** One NPR request line L1 (2 x 50,000.00 = 100,000.00) and the quotations each test sets. */
const input = (overrides: Partial<ComparisonInput> = {}): ComparisonInput => ({
  rfq: { id: RFQ, number: 'RFQ-T-1', recommendedQuotationId: null },
  prFxRate: null,
  prLines: [prLine(L1, 1)],
  quotations: [],
  quotationLines: [],
  scores: [],
  ...overrides,
});

const two = (q1Gross: string, q2Gross: string): ComparisonInput =>
  input({
    quotations: [quote(Q1), quote(Q2)],
    quotationLines: [qline(Q1, L1, q1Gross), qline(Q2, L1, q2Gross)],
  });

const cellOf = (view: ReturnType<typeof buildComparison>, lineId: string, quotationId: string) => {
  const line = view.lines.find((l) => l.purchaseRequestLineId === lineId);
  const cell = line?.cells.find((c) => c.quotationId === quotationId);
  if (!cell) throw new Error(`no cell for ${quotationId} on ${lineId}`);
  return cell;
};

describe('line comparison rules', () => {
  it('marks the lowest amount of each line', () => {
    const view = buildComparison(two('90000.00', '120000.00'), { showScores: true });
    expect(cellOf(view, L1, Q1).isLowest).toBe(true);
    expect(cellOf(view, L1, Q2).isLowest).toBe(false);
  });

  it('marks every tied lowest amount', () => {
    const view = buildComparison(two('90000.00', '90000.00'), { showScores: true });
    for (const q of [Q1, Q2]) {
      expect(cellOf(view, L1, q).isLowest).toBe(true);
      expect(cellOf(view, L1, q).diffFromLowestNpr).toBe('0.00');
    }
  });

  it('states the difference from the estimate in NPR and percent', () => {
    const view = buildComparison(two('90000.00', '120000.00'), { showScores: true });
    expect(cellOf(view, L1, Q1).diffFromEstimateNpr).toBe('-10000.00');
    expect(cellOf(view, L1, Q1).diffFromEstimatePct).toBe('-10.00');
    expect(cellOf(view, L1, Q2).diffFromEstimateNpr).toBe('20000.00');
    expect(cellOf(view, L1, Q2).diffFromEstimatePct).toBe('20.00');
  });

  it('states the difference from the lowest in NPR and percent', () => {
    const view = buildComparison(two('90000.00', '120000.00'), { showScores: true });
    expect(cellOf(view, L1, Q2).diffFromLowestNpr).toBe('30000.00');
    expect(cellOf(view, L1, Q2).diffFromLowestPct).toBe('33.33');
    expect(cellOf(view, L1, Q1).diffFromLowestNpr).toBe('0.00');
    expect(cellOf(view, L1, Q1).diffFromLowestPct).toBe('0.00');
  });

  it('a line a vendor skipped is not quoted and does not count for the lowest', () => {
    const view = buildComparison(
      input({
        prLines: [prLine(L1, 1), prLine(L2, 2)],
        quotations: [quote(Q1), quote(Q2)],
        quotationLines: [
          qline(Q1, L1, '95000.00'),
          qline(Q1, L2, '110000.00'),
          qline(Q2, L1, '90000.00'),
        ],
      }),
      { showScores: true },
    );
    expect(cellOf(view, L2, Q2)).toEqual({
      quotationId: Q2,
      quoted: false,
      quantity: null,
      unitPrice: null,
      lineTotalNpr: null,
      diffFromEstimateNpr: null,
      diffFromEstimatePct: null,
      diffFromLowestNpr: null,
      diffFromLowestPct: null,
      isLowest: false,
    });
    expect(cellOf(view, L2, Q1).isLowest).toBe(true);
    expect(cellOf(view, L2, Q1).diffFromLowestNpr).toBe('0.00');
    expect(cellOf(view, L1, Q2).isLowest).toBe(true);
  });

  it("brings each currency to NPR at its own quotation's rate", () => {
    const view = buildComparison(
      input({
        quotations: [quote(Q1), quote(Q2, { currency: 'USD', fxRate: '133.250000' })],
        quotationLines: [qline(Q1, L1, '100000.00'), qline(Q2, L1, '700.00', '350.00')],
      }),
      { showScores: true },
    );
    expect(cellOf(view, L1, Q2).lineTotalNpr).toBe('93275.00');
    expect(cellOf(view, L1, Q2).isLowest).toBe(true);
    expect(cellOf(view, L1, Q2).unitPrice).toBe('350.00');
    expect(cellOf(view, L1, Q1).isLowest).toBe(false);
  });

  it('rounds half up to two places', () => {
    expect(toNpr('0.01', '0.500000')).toBe('0.01');
    expect(percentOf('1.00', '3.00')).toBe('33.33');
    expect(percentOf('2.00', '3.00')).toBe('66.67');
    expect(percentOf('-0.00001', '1')).toBe('0.00');
  });

  it('has no percent when the base is zero', () => {
    expect(percentOf('5.00', '0.00')).toBeNull();
  });

  it('lists vendors cheapest first with tax that adds up to the total', () => {
    const view = buildComparison(
      input({
        quotations: [
          quote(Q1, { totalNpr: '113000.00', subtotal: '100000.00' }),
          quote(Q2, { totalNpr: '101700.00', subtotal: '90000.00' }),
        ],
      }),
      { showScores: true },
    );
    expect(view.vendors.map((v) => v.quotationId)).toEqual([Q2, Q1]);
    expect(view.vendors[0]?.taxNpr).toBe('11700.00');
    for (const v of view.vendors) {
      const cents = (s: string) => BigInt(s.replace('.', ''));
      expect(cents(v.subtotalNpr) + cents(v.taxNpr)).toBe(cents(v.totalNpr));
    }
  });

  it('leaves the score key out without the right to see scores', () => {
    const scored = input({
      quotations: [quote(Q1), quote(Q2)],
      scores: [
        { vendorQuotationId: Q1, score: '4' },
        { vendorQuotationId: Q1, score: '5' },
      ],
    });
    const shown = buildComparison(scored, { showScores: true });
    expect(shown.vendors.find((v) => v.quotationId === Q1)?.score).toBe('4.50');
    expect(shown.vendors.find((v) => v.quotationId === Q2)?.score).toBeNull();
    const hidden = buildComparison(scored, { showScores: false });
    for (const v of hidden.vendors) expect('score' in v).toBe(false);
  });

  it('a vendor quoting another quantity is marked and left out of the lowest and the percentages', () => {
    const view = buildComparison(
      input({
        quotations: [quote(Q1), quote(Q2)],
        quotationLines: [
          qline(Q1, L1, '100000.00', '50000.00', '2'),
          qline(Q2, L1, '60000.00', '60000.00', '1'),
        ],
      }),
      { showScores: true },
    );
    expect(cellOf(view, L1, Q1)).toMatchObject({ quantity: '2', isLowest: true });
    expect(cellOf(view, L1, Q2)).toMatchObject({
      quoted: true,
      quantity: '1',
      lineTotalNpr: '60000.00',
      isLowest: false,
      diffFromEstimatePct: null,
      diffFromLowestPct: null,
    });
  });

  it('a quote for 1 of 10 units is not the lowest', () => {
    const view = buildComparison(
      input({
        prLines: [
          prLine(L1, 1, {
            quantity: '10',
            estimatedUnitPrice: '1000.00',
            estimatedAmount: '10000.00',
          }),
        ],
        quotations: [quote(Q1), quote(Q2)],
        quotationLines: [
          qline(Q1, L1, '1200.00', '1200.00', '1'),
          qline(Q2, L1, '9500.00', '950.00', '10.0000'),
        ],
      }),
      { showScores: true },
    );
    expect(cellOf(view, L1, Q1).isLowest).toBe(false);
    expect(cellOf(view, L1, Q1).diffFromEstimatePct).toBeNull();
    expect(cellOf(view, L1, Q2).isLowest).toBe(true);
    expect(cellOf(view, L1, Q2).diffFromEstimatePct).toBe('-5.00');
  });
});
