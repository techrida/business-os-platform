import { describe, expect, it } from 'vitest';

import { computeLineVariance, countVariance, matchSerials, unitCostOf } from './stock-count.rules';

describe('stock count rules', () => {
  it('matchSerials finds matched, missing and unexpected units ignoring case', () => {
    expect(
      matchSerials(
        ['p-1', 'X-9'],
        [
          { id: 'serial-1', serialNo: 'P-1' },
          { id: 'serial-2', serialNo: 'P-2' },
        ],
      ),
    ).toEqual({
      matched: [{ serialNo: 'P-1', serialId: 'serial-1' }],
      missing: [{ serialNo: 'P-2', serialId: 'serial-2' }],
      unexpected: ['X-9'],
    });
  });

  it.each([
    ['less than system', '8', '-2.0000', '-200.00'],
    ['more than system', '12', '2.0000', '200.00'],
    ['equal to system', '10', '0.0000', '0.00'],
  ])(
    'computeLineVariance values a plain line at the pool average (%s)',
    (_label, countedQuantity, quantity, valueNpr) => {
      expect(
        computeLineVariance({
          tracking: 'none',
          systemQuantity: '10',
          countedQuantity,
          unitCostNpr: '100.00',
          missingCostsNpr: [],
          unexpectedCount: 0,
        }),
      ).toEqual({ quantity, valueNpr });
    },
  );

  it('computeLineVariance and countVariance for serial lines and the metric', () => {
    expect(
      computeLineVariance({
        tracking: 'serial',
        systemQuantity: '3',
        countedQuantity: '3',
        unitCostNpr: '500.00',
        missingCostsNpr: ['500.00'],
        unexpectedCount: 1,
      }),
    ).toEqual({ quantity: '0.0000', valueNpr: '0.00' });

    expect(
      countVariance([
        { systemQuantity: '10', varianceQuantity: '-2', varianceValueNpr: '-200.00' },
        { systemQuantity: '3', varianceQuantity: '0', varianceValueNpr: '0.00' },
      ]),
    ).toEqual({ quantity: '-2.0000', valueNpr: '-200.00', percent: '15.4' });

    expect(
      countVariance([{ systemQuantity: '0', varianceQuantity: '1', varianceValueNpr: '500.00' }]),
    ).toEqual({ quantity: '1.0000', valueNpr: '500.00', percent: '100.0' });
  });

  it('unitCostOf rounds and handles an empty pool', () => {
    expect(unitCostOf({ quantity: '3', valueNpr: '100.00' })).toBe('33.33');
    expect(unitCostOf(null)).toBe('0.00');
    expect(unitCostOf({ quantity: '0', valueNpr: '0' })).toBe('0.00');
  });
});
