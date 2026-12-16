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
  _entered: readonly string[],
  _system: readonly { id: string; serialNo: string }[],
): SerialMatch {
  throw new Error('not implemented');
}

/** Pool average: valueNpr / quantity, half-up to 2 places; '0.00' when the pool is missing or empty. */
export function unitCostOf(_pool: { quantity: string; valueNpr: string } | null): string {
  throw new Error('not implemented');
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
export function computeLineVariance(
  _input: LineVarianceInput,
): { quantity: string; valueNpr: string } {
  throw new Error('not implemented');
}

/** The count's variance figure (the "stock variance" metric). */
export function countVariance(
  _lines: readonly {
    systemQuantity: string;
    varianceQuantity: string;
    varianceValueNpr: string;
  }[],
): { quantity: string; valueNpr: string; percent: string } {
  throw new Error('not implemented');
}
