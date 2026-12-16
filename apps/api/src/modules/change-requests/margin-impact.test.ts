import { describe, expect, it } from 'vitest';

import { changeRequestMarginImpactPct } from './margin-impact';

describe('changeRequestMarginImpactPct', () => {
  it.each([
    ['100.00', '50.00', '50.0000'],
    ['10.00', '50.00', '-400.0000'],
    ['-100.00', '-50.00', '50.0000'],
    ['-600.00', '-50.00', '91.6667'],
    ['150000.00', '160000.00', '-6.6667'],
    ['100.00', '0', '100.0000'],
    ['0.01', '1000000.00', null],
    ['100.00', null, null],
    [null, '50.00', null],
  ] as const)(
    'works out the margin for price %s and cost %s',
    (nprEquivalent, internalCostImpactNpr, expected) => {
      expect(changeRequestMarginImpactPct(nprEquivalent, internalCostImpactNpr)).toBe(expected);
    },
  );
});
