// Stock cost rules (P7 unit S22; names/supply/api.md 4.7). Moving average for non-serial items, unit cost for serial
// items. Values are NPR with 2 decimals; quantities have up to 4.
import type { Dec } from './money.js';

export interface CostPool {
  quantity: Dec;
  valueNpr: Dec;
}

/** Cost of `quantityOut` units: quantityOut x valueNpr / quantity, half-up to 2 places; the whole value when quantityOut equals quantity. */
export function averageCostOut(pool: CostPool, quantityOut: Dec): Dec {
  throw new Error('not implemented');
}

/** Pool after a movement: adds a signed quantity and a signed value. */
export function applyToPool(pool: CostPool, quantityDelta: Dec, valueDelta: Dec): CostPool {
  throw new Error('not implemented');
}

/** Per-unit costs of a serial line: `lineValueNpr` split over `units` equal weights; the parts sum to the line value. */
export function splitSerialCosts(lineValueNpr: Dec, units: number): Dec[] {
  throw new Error('not implemented');
}

export interface CoverageSplit {
  toStockNpr: Dec;
  toPpvNpr: Dec;
}

/** Bill variance split: the share for `coveredQuantity` of `billedQuantity` revalues stock, the rest is purchase price variance. Signed; the two parts sum to `varianceNpr`. */
export function splitByCoverage(
  varianceNpr: Dec,
  billedQuantity: Dec,
  coveredQuantity: Dec,
): CoverageSplit {
  throw new Error('not implemented');
}
