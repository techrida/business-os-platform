import { describe, expect, it } from 'vitest';

import { Dec } from '@bos/money-rules';

import { lineVariance } from './stock-match.rules';

const d = (v: string | number) => new Dec(v);
const money = (v: Dec) => v.toFixed(2);

describe('stock match rules', () => {
  it('R1 all covered: the whole difference goes to stock', () => {
    const v = lineVariance({
      expenseNpr: d(1100),
      grniClearedNpr: d(1000),
      billedQuantity: d(10),
      coveredQuantity: d(10),
      poolValueNpr: d(5000),
    });
    expect(money(v.varianceNpr)).toBe('100.00');
    expect(money(v.toStockNpr)).toBe('100.00');
    expect(money(v.toPpvNpr)).toBe('0.00');
  });

  it('R2 none covered: the whole difference is price variance', () => {
    const up = lineVariance({
      expenseNpr: d(1100),
      grniClearedNpr: d(1000),
      billedQuantity: d(10),
      coveredQuantity: d(0),
      poolValueNpr: d(5000),
    });
    expect(money(up.varianceNpr)).toBe('100.00');
    expect(money(up.toStockNpr)).toBe('0.00');
    expect(money(up.toPpvNpr)).toBe('100.00');
    const down = lineVariance({
      expenseNpr: d(950),
      grniClearedNpr: d(1000),
      billedQuantity: d(10),
      coveredQuantity: d(0),
      poolValueNpr: d(5000),
    });
    expect(money(down.varianceNpr)).toBe('-50.00');
    expect(money(down.toStockNpr)).toBe('0.00');
    expect(money(down.toPpvNpr)).toBe('-50.00');
  });

  it('R3 part covered: split by quantity, half-up, summing to the variance', () => {
    const up = lineVariance({
      expenseNpr: d('1000.00'),
      grniClearedNpr: d('900.00'),
      billedQuantity: d(3),
      coveredQuantity: d(1),
      poolValueNpr: d(5000),
    });
    expect(money(up.varianceNpr)).toBe('100.00');
    expect(money(up.toStockNpr)).toBe('33.33');
    expect(money(up.toPpvNpr)).toBe('66.67');
    const down = lineVariance({
      expenseNpr: d('800.00'),
      grniClearedNpr: d('900.00'),
      billedQuantity: d(3),
      coveredQuantity: d(1),
      poolValueNpr: d(5000),
    });
    expect(money(down.varianceNpr)).toBe('-100.00');
    expect(money(down.toStockNpr)).toBe('-33.33');
    expect(money(down.toPpvNpr)).toBe('-66.67');
  });
});
