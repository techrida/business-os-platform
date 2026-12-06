import { describe, expect, it } from 'vitest';

import { Dec, moneyToString } from './money.js';
import { applyToPool, averageCostOut, splitByCoverage, splitSerialCosts } from './stock-cost.js';

const pool = (quantity: string, valueNpr: string) => ({
  quantity: new Dec(quantity),
  valueNpr: new Dec(valueNpr),
});
const out = (quantity: string, valueNpr: string, quantityOut: string): string =>
  moneyToString(averageCostOut(pool(quantity, valueNpr), new Dec(quantityOut)));

describe('averageCostOut', () => {
  it('takes the moving average out and the whole value when the pool empties', () => {
    expect(out('15', '1650.00', '4')).toBe('440.00');
    expect(out('3', '1.00', '1')).toBe('0.33');
    expect(out('2', '0.67', '1')).toBe('0.34');
    expect(out('1', '0.33', '1')).toBe('0.33');
    expect(() => out('15', '1650.00', '16')).toThrow(RangeError);
    expect(() => out('15', '1650.00', '0')).toThrow(RangeError);
  });
});
