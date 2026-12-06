// Stock cost rules (P7 unit S22; names/supply/api.md 4.7). Moving average for non-serial items, unit cost for serial
// items. Values are NPR with 2 decimals; quantities have up to 4.
import { allocateLargestRemainder } from './allocate.js';
import { Dec } from './money.js';

/**
 * value x part / whole, half-up to 2 places. Worked at 80 digits: the product of two 18-digit database values needs
 * 36, more than Dec's 34, and a rounded product can land on a half paisa that the exact one does not.
 */
const Wide = Dec.clone({ precision: 80 });
function proportion(value: Dec, part: Dec, whole: Dec): Dec {
  const exact = new Wide(value.toFixed()).times(part.toFixed()).div(whole.toFixed());
  return new Dec(exact.toDecimalPlaces(2, Wide.ROUND_HALF_UP).toFixed(2));
}

export interface CostPool {
  quantity: Dec;
  valueNpr: Dec;
}

/** Cost of `quantityOut` units: quantityOut x valueNpr / quantity, half-up to 2 places; the whole value when quantityOut equals quantity. */
export function averageCostOut(pool: CostPool, quantityOut: Dec): Dec {
  if (!quantityOut.greaterThan(0)) throw new RangeError('The quantity out must be above zero.');
  if (quantityOut.greaterThan(pool.quantity)) {
    throw new RangeError('The quantity out is more than the pool holds.');
  }
  if (quantityOut.equals(pool.quantity)) return pool.valueNpr;
  return proportion(pool.valueNpr, quantityOut, pool.quantity);
}

/** Pool after a movement: adds a signed quantity and a signed value. */
export function applyToPool(pool: CostPool, quantityDelta: Dec, valueDelta: Dec): CostPool {
  const quantity = pool.quantity.plus(quantityDelta);
  const valueNpr = pool.valueNpr.plus(valueDelta);
  if (quantity.isNegative() || valueNpr.isNegative()) {
    throw new RangeError('A cost pool cannot go below zero.');
  }
  if (quantity.isZero() && !valueNpr.isZero()) {
    throw new RangeError('An empty cost pool must have no value.');
  }
  return { quantity, valueNpr };
}

/** Per-unit costs of a serial line: `lineValueNpr` split over `units` equal weights; the parts sum to the line value. */
export function splitSerialCosts(lineValueNpr: Dec, units: number): Dec[] {
  if (!Number.isInteger(units) || units < 1) {
    throw new RangeError('A serial line needs at least one unit.');
  }
  return allocateLargestRemainder(
    lineValueNpr,
    Array.from({ length: units }, () => new Dec(1)),
  );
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
  if (!billedQuantity.greaterThan(0)) {
    throw new RangeError('The billed quantity must be above zero.');
  }
  const covered = Dec.max(0, Dec.min(coveredQuantity, billedQuantity));
  if (covered.equals(billedQuantity)) return { toStockNpr: varianceNpr, toPpvNpr: new Dec(0) };
  if (covered.isZero()) return { toStockNpr: new Dec(0), toPpvNpr: varianceNpr };
  // ROUND_HALF_UP rounds a negative value away from zero, so a negative variance splits symmetrically.
  const toStockNpr = proportion(varianceNpr, covered, billedQuantity);
  return { toStockNpr, toPpvNpr: varianceNpr.minus(toStockNpr) };
}
