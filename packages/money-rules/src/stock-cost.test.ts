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
  // Largest values the database holds: the product needs more digits than Dec's 34.
  it('rounds once, exactly, at the largest stored values', () => {
    expect(out('99999999999999.9997', '9999999999999999.98', '49999999999999.9998')).toBe(
      '4999999999999999.98',
    );
    expect(out('99999999999999.9999', '5000000000000000.00', '99999999999999.9998')).toBe(
      '4999999999999999.99',
    );
  });
});

describe('applyToPool', () => {
  it('adds signed movements to the pool and refuses a negative or valued empty pool', () => {
    const show = (p: { quantity: Dec; valueNpr: Dec }) => [
      p.quantity.toString(),
      moneyToString(p.valueNpr),
    ];
    const a = applyToPool(pool('10', '1000.00'), new Dec(5), new Dec('650.00'));
    expect(show(a)).toEqual(['15', '1650.00']);
    const b = applyToPool(a, new Dec(-4), new Dec('-440.00'));
    expect(show(b)).toEqual(['11', '1210.00']);
    const c = applyToPool(b, new Dec(0), new Dec('10.00'));
    expect(show(c)).toEqual(['11', '1220.00']);
    expect(() => applyToPool(pool('1', '5.00'), new Dec(-1), new Dec('-4.00'))).toThrow(RangeError);
    expect(() => applyToPool(pool('1', '5.00'), new Dec(-2), new Dec('-5.00'))).toThrow(RangeError);
  });
});

describe('splitSerialCosts', () => {
  it('splits a serial line into unit costs that sum to the line', () => {
    const parts = splitSerialCosts(new Dec('100.00'), 3);
    expect(parts.map(moneyToString)).toEqual(['33.34', '33.33', '33.33']);
    expect(moneyToString(parts.reduce((a, b) => a.plus(b), new Dec(0)))).toBe('100.00');
    expect(() => splitSerialCosts(new Dec('100.00'), 0)).toThrow(RangeError);
  });
});

describe('splitByCoverage', () => {
  it.each([
    ['10.00', '5', '5', '10.00', '0.00'],
    ['10.00', '5', '0', '0.00', '10.00'],
    ['10.00', '3', '1', '3.33', '6.67'],
    ['-10.00', '3', '1', '-3.33', '-6.67'],
    ['10.00', '5', '7', '10.00', '0.00'],
  ])(
    'splits a bill variance by stock coverage: %s over %s billed, %s covered',
    (variance, billed, covered, toStock, toPpv) => {
      const split = splitByCoverage(new Dec(variance), new Dec(billed), new Dec(covered));
      expect([moneyToString(split.toStockNpr), moneyToString(split.toPpvNpr)]).toEqual([
        toStock,
        toPpv,
      ]);
    },
  );

  it('rounds once, exactly, at the largest stored values', () => {
    const split = splitByCoverage(
      new Dec('5000000000000000.00'),
      new Dec('99999999999999.9999'),
      new Dec('99999999999999.9998'),
    );
    expect(moneyToString(split.toStockNpr)).toBe('4999999999999999.99');
    expect(moneyToString(split.toPpvNpr)).toBe('0.01');
  });

  it('refuses a billed quantity of zero or below', () => {
    expect(() => splitByCoverage(new Dec('10.00'), new Dec(0), new Dec(0))).toThrow(
      'The billed quantity must be above zero.',
    );
    expect(() => splitByCoverage(new Dec('10.00'), new Dec(-1), new Dec(0))).toThrow(RangeError);
  });
});
