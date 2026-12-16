import { describe, expect, it } from 'vitest';

import { computeLineVariance, matchSerials } from './stock-count.rules';

describe('stock count rules', () => {
  it('matchSerials finds matched, missing and unexpected units ignoring case', () => {
    expect(
      matchSerials(['p-1', 'X-9'], [
        { id: 'serial-1', serialNo: 'P-1' },
        { id: 'serial-2', serialNo: 'P-2' },
      ]),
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
});
