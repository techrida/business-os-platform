// Line comparison of an RFQ (unit S05): pure maths, no database and no Nest. Every amount is a decimal string and
// every sum or difference runs on Dec, never on a JS number.
import type {
  Currency,
  RfqComparisonCell,
  RfqComparisonLine,
  RfqComparisonVendor,
  RfqComparisonView,
} from '@bos/contracts';
import { Dec, moneyToString, parseDecimal } from '@bos/money-rules';

export interface ComparisonPrLine {
  id: string;
  lineNo: number;
  description: string;
  uom: string;
  quantity: string;
  estimatedUnitPrice: string;
  estimatedAmount: string;
}
export interface ComparisonQuotation {
  id: string;
  vendorId: string;
  vendorName: string;
  revisionNo: number;
  currency: Currency;
  fxRate: string;
  subtotal: string;
  totalNpr: string;
  deliveryDays: number | null;
  warranty: string | null;
  terms: string | null;
}
export interface ComparisonQuotationLine {
  vendorQuotationId: string;
  prLineId: string;
  quantity: string;
  unitPrice: string;
  gross: string;
}
export interface ComparisonInput {
  rfq: { id: string; number: string; recommendedQuotationId: string | null };
  /** The purchase request's rate to NPR; null is read as 1 (an NPR request). */
  prFxRate: string | null;
  prLines: readonly ComparisonPrLine[];
  quotations: readonly ComparisonQuotation[];
  quotationLines: readonly ComparisonQuotationLine[];
  scores: readonly { vendorQuotationId: string; score: string }[];
}

/** amount x rate, rounded to 2 places half up, as numeric(18,2) text. */
export function toNpr(amount: string, rate: string): string {
  return moneyToString(parseDecimal(amount).times(parseDecimal(rate)));
}

/** a - b as numeric(18,2) text (may be negative). */
export function diffMoney(a: string, b: string): string {
  return moneyToString(parseDecimal(a).minus(parseDecimal(b)));
}

/** diff / base x 100, rounded to 2 places half up, always 2 decimals ("-0.00" becomes "0.00"); null when base is 0. */
export function percentOf(diff: string, base: string): string | null {
  const b = parseDecimal(base);
  if (b.isZero()) return null;
  const p = parseDecimal(diff).div(b).times(100).toDecimalPlaces(2, Dec.ROUND_HALF_UP).toFixed(2);
  return p === '-0.00' ? '0.00' : p;
}

/** The smallest amount, or null for an empty list. */
export function lowestOf(amounts: readonly string[]): string | null {
  if (amounts.length === 0) return null;
  return moneyToString(Dec.min(...amounts.map(parseDecimal)));
}

/** The mean of the scores, 2 places half up; null for none. */
export function meanScore(scores: readonly string[]): string | null {
  if (scores.length === 0) return null;
  const sum = scores.reduce((acc, s) => acc.plus(parseDecimal(s)), new Dec(0));
  return moneyToString(sum.div(scores.length));
}

/** The whole view. `showScores` false leaves the `score` key out of every vendor. */
export function buildComparison(
  input: ComparisonInput,
  options: { showScores: boolean },
): RfqComparisonView {
  const vendors: RfqComparisonVendor[] = input.quotations
    .map((q) => {
      const subtotalNpr = toNpr(q.subtotal, q.fxRate);
      const tax = diffMoney(q.totalNpr, subtotalNpr);
      const vendor: RfqComparisonVendor = {
        quotationId: q.id,
        vendorId: q.vendorId,
        vendorName: q.vendorName,
        revisionNo: q.revisionNo,
        currency: q.currency,
        fxRate: q.fxRate,
        subtotalNpr,
        taxNpr: tax.startsWith('-') ? '0.00' : tax,
        totalNpr: q.totalNpr,
        deliveryDays: q.deliveryDays,
        warranty: q.warranty,
        terms: q.terms,
        isRecommended: q.id === input.rfq.recommendedQuotationId,
      };
      if (options.showScores) {
        vendor.score = meanScore(
          input.scores.filter((s) => s.vendorQuotationId === q.id).map((s) => s.score),
        );
      }
      return vendor;
    })
    .sort(
      (a, b) =>
        parseDecimal(a.totalNpr).comparedTo(parseDecimal(b.totalNpr)) ||
        a.vendorName.localeCompare(b.vendorName) ||
        a.quotationId.localeCompare(b.quotationId),
    );

  const rate = input.prFxRate ?? '1';
  const lines = [...input.prLines]
    .sort((a, b) => a.lineNo - b.lineNo)
    .map((l): RfqComparisonLine => {
      const estimatedAmountNpr = toNpr(l.estimatedAmount, rate);
      const quoted = vendors.map((v) => {
        const ql = input.quotationLines.find(
          (x) => x.vendorQuotationId === v.quotationId && x.prLineId === l.id,
        );
        return {
          quotationId: v.quotationId,
          line:
            ql === undefined
              ? null
              : {
                  quantity: ql.quantity,
                  unitPrice: ql.unitPrice,
                  lineTotalNpr: toNpr(ql.gross, v.fxRate),
                  // A quote for another quantity is not like for like: no Lowest mark and no percents.
                  sameQuantity: parseDecimal(ql.quantity).eq(parseDecimal(l.quantity)),
                },
        };
      });
      const lowest = lowestOf(
        quoted.flatMap((c) => (c.line?.sameQuantity ? [c.line.lineTotalNpr] : [])),
      );
      const cells = quoted.map(({ quotationId, line }): RfqComparisonCell => {
        if (line === null) return notQuoted(quotationId);
        const diffFromEstimateNpr = diffMoney(line.lineTotalNpr, estimatedAmountNpr);
        const diffFromLowestNpr = lowest === null ? null : diffMoney(line.lineTotalNpr, lowest);
        const comparable = line.sameQuantity && lowest !== null;
        return {
          quotationId,
          quoted: true,
          quantity: line.quantity,
          unitPrice: line.unitPrice,
          lineTotalNpr: line.lineTotalNpr,
          diffFromEstimateNpr,
          diffFromEstimatePct: line.sameQuantity
            ? percentOf(diffFromEstimateNpr, estimatedAmountNpr)
            : null,
          diffFromLowestNpr,
          diffFromLowestPct:
            comparable && diffFromLowestNpr !== null ? percentOf(diffFromLowestNpr, lowest) : null,
          isLowest: comparable && parseDecimal(line.lineTotalNpr).eq(parseDecimal(lowest)),
        };
      });
      return {
        purchaseRequestLineId: l.id,
        lineNo: l.lineNo,
        description: l.description,
        uom: l.uom,
        quantity: l.quantity,
        estimatedUnitPrice: l.estimatedUnitPrice,
        estimatedAmountNpr,
        cells,
      };
    });

  return { rfqId: input.rfq.id, rfqNumber: input.rfq.number, vendors, lines };
}

function notQuoted(quotationId: string): RfqComparisonCell {
  return {
    quotationId,
    quoted: false,
    quantity: null,
    unitPrice: null,
    lineTotalNpr: null,
    diffFromEstimateNpr: null,
    diffFromEstimatePct: null,
    diffFromLowestNpr: null,
    diffFromLowestPct: null,
    isLowest: false,
  };
}
