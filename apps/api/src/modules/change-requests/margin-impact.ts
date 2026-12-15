import { Dec } from '@bos/money-rules';

/** The widest margin margin_impact_pct numeric(9,4) holds (5 integer digits). */
export const MARGIN_IMPACT_LIMIT = '99999.9999';

/**
 * The margin of a change request in percent, 4 places, half up: (price - cost) x 100 / price, where price is the
 * NPR equivalent and cost the internal cost impact in NPR. Null when either is missing, when the price is zero, or
 * when the result is beyond MARGIN_IMPACT_LIMIT. Same rule as the quotation margin (quotations/pricing/pricing.ts:65).
 */
export function changeRequestMarginImpactPct(
  nprEquivalent: string | null,
  internalCostImpactNpr: string | null,
): string | null {
  if (nprEquivalent === null || internalCostImpactNpr === null) return null;

  const price = new Dec(nprEquivalent);
  const cost = new Dec(internalCostImpactNpr);
  if (price.isZero()) return null;

  const margin = price.minus(cost).times(100).div(price).toDecimalPlaces(4, Dec.ROUND_HALF_UP);
  if (margin.abs().gt(MARGIN_IMPACT_LIMIT)) return null;

  return margin.toFixed(4);
}
