import { Dec, roundMoney } from '@bos/money-rules';

export const STOCK_COUNT_SERIES = 'CNT';
export const STOCK_COUNT_OWNER_TYPE = 'stock_count';
export const STOCK_COUNT_AUDIT_ENTITY = 'stock_counts';
/** Location kinds a count covers. Stock in transit is not on a shelf. */
export const COUNTABLE_LOCATION_KINDS = ['storage', 'quarantine'] as const;

export interface SerialMatch {
  matched: { serialNo: string; serialId: string }[];
  missing: { serialNo: string; serialId: string }[];
  unexpected: string[];
}

/** Compares what was entered with the units the system holds at the place. Case is ignored. */
export function matchSerials(
  entered: readonly string[],
  system: readonly { id: string; serialNo: string }[],
): SerialMatch {
  const bySerial = new Map(system.map((unit) => [unit.serialNo.toLowerCase(), unit]));
  const matchedSystemSerials = new Set<string>();
  const matched: SerialMatch['matched'] = [];
  const unexpected: string[] = [];

  for (const value of entered) {
    const serialNo = value.trim();
    const unit = bySerial.get(serialNo.toLowerCase());
    if (unit) {
      matchedSystemSerials.add(unit.serialNo.toLowerCase());
      matched.push({ serialNo: unit.serialNo, serialId: unit.id });
    } else {
      unexpected.push(serialNo);
    }
  }

  const missing = system
    .filter((unit) => !matchedSystemSerials.has(unit.serialNo.toLowerCase()))
    .map((unit) => ({ serialNo: unit.serialNo, serialId: unit.id }));

  return {
    matched: matched.sort((a, b) => a.serialNo.localeCompare(b.serialNo)),
    missing: missing.sort((a, b) => a.serialNo.localeCompare(b.serialNo)),
    unexpected: unexpected.sort((a, b) => a.localeCompare(b)),
  };
}

/** Pool average: valueNpr / quantity, half-up to 2 places; '0.00' when the pool is missing or empty. */
export function unitCostOf(pool: { quantity: string; valueNpr: string } | null): string {
  if (!pool || new Dec(pool.quantity).isZero()) return '0.00';
  return roundMoney(new Dec(pool.valueNpr).div(pool.quantity)).toFixed(2);
}

export interface LineVarianceInput {
  tracking: 'none' | 'serial' | 'batch';
  systemQuantity: string;
  countedQuantity: string;
  unitCostNpr: string;
  /** Serial items only: costs of the missing units. */
  missingCostsNpr: readonly string[];
  /** Serial items only: how many unexpected units. */
  unexpectedCount: number;
}

/** Signed variance of one line: quantity with 4 places, value with 2 places. */
export function computeLineVariance(input: LineVarianceInput): {
  quantity: string;
  valueNpr: string;
} {
  const quantity = new Dec(input.countedQuantity).minus(input.systemQuantity);
  const value =
    input.tracking === 'serial'
      ? new Dec(input.unitCostNpr)
          .times(input.unexpectedCount)
          .minus(input.missingCostsNpr.reduce((sum, cost) => sum.plus(cost), new Dec('0')))
      : quantity.times(input.unitCostNpr);

  return {
    quantity: quantity.toFixed(4),
    valueNpr: roundMoney(value).toFixed(2),
  };
}

/** The count's variance figure (the "stock variance" metric). */
export function countVariance(
  lines: readonly {
    systemQuantity: string;
    varianceQuantity: string;
    varianceValueNpr: string;
  }[],
): { quantity: string; valueNpr: string; percent: string } {
  const totals = lines.reduce(
    (sum, line) => ({
      systemQuantity: sum.systemQuantity.plus(line.systemQuantity),
      varianceQuantity: sum.varianceQuantity.plus(line.varianceQuantity),
      absoluteVarianceQuantity: sum.absoluteVarianceQuantity.plus(
        new Dec(line.varianceQuantity).abs(),
      ),
      varianceValueNpr: sum.varianceValueNpr.plus(line.varianceValueNpr),
    }),
    {
      systemQuantity: new Dec('0'),
      varianceQuantity: new Dec('0'),
      absoluteVarianceQuantity: new Dec('0'),
      varianceValueNpr: new Dec('0'),
    },
  );
  const percent = totals.systemQuantity.isZero()
    ? totals.absoluteVarianceQuantity.isZero()
      ? '0.0'
      : '100.0'
    : totals.absoluteVarianceQuantity
        .div(totals.systemQuantity)
        .times(100)
        .toDecimalPlaces(1, Dec.ROUND_HALF_UP)
        .toFixed(1);

  return {
    quantity: totals.varianceQuantity.toFixed(4),
    valueNpr: totals.varianceValueNpr.toFixed(2),
    percent,
  };
}
