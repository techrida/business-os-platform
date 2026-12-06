// Line comparison of an RFQ (unit S05): pure maths, no database and no Nest. Every amount is a decimal string and
// every sum or difference runs on Dec, never on a JS number.
import type { Currency, RfqComparisonView } from '@bos/contracts';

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
export function toNpr(_amount: string, _rate: string): string {
  throw new Error('not implemented');
}

/** a - b as numeric(18,2) text (may be negative). */
export function diffMoney(_a: string, _b: string): string {
  throw new Error('not implemented');
}

/** diff / base x 100, rounded to 2 places half up, always 2 decimals ("-0.00" becomes "0.00"); null when base is 0. */
export function percentOf(_diff: string, _base: string): string | null {
  throw new Error('not implemented');
}

/** The smallest amount, or null for an empty list. */
export function lowestOf(_amounts: readonly string[]): string | null {
  throw new Error('not implemented');
}

/** The mean of the scores, 2 places half up; null for none. */
export function meanScore(_scores: readonly string[]): string | null {
  throw new Error('not implemented');
}

/** The whole view. `showScores` false leaves the `score` key out of every vendor. */
export function buildComparison(
  _input: ComparisonInput,
  _options: { showScores: boolean },
): RfqComparisonView {
  throw new Error('not implemented');
}
