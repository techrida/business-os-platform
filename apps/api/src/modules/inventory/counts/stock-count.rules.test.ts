import { describe, expect, it } from 'vitest';

import { matchSerials } from './stock-count.rules';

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
});
