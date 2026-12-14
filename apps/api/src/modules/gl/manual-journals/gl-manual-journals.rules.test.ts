import { describe, expect, it } from 'vitest';

import {
  manualJournalFactsOf,
  reversalMemo,
  sidesTotal,
  swapSide,
} from './gl-manual-journals.rules.js';

describe('manual journal totals, swap, memo and facts', () => {
  it('totals rounded NPR line values, swaps sides, trims a bounded reversal memo and emits exact facts', () => {
    expect(
      sidesTotal([
        { side: 'debit', amountNpr: '0.10' },
        { side: 'debit', amountNpr: '0.10' },
        { side: 'credit', amountNpr: '0.20' },
        { side: 'debit', amountNpr: '0.10' },
        { side: 'credit', amountNpr: '0.10' },
      ]),
    ).toEqual({ debitNpr: '0.30', creditNpr: '0.30' });
    expect(swapSide('debit')).toBe('credit');
    expect(swapSide('credit')).toBe('debit');

    const memo = reversalMemo('MJ-2026/27-00001', `  ${'x'.repeat(600)}  `);
    expect(memo).toHaveLength(500);
    expect(memo).toMatch(/^Reversal of MJ-2026\/27-00001: x/);
    expect(memo.endsWith('…')).toBe(true);
    expect(
      manualJournalFactsOf({
        amountNpr: '1500000.00',
        kind: 'adjustment',
        requesterIsFounder: true,
        ignored: 'extra',
      }),
    ).toEqual({ amountNpr: '1500000.00', kind: 'adjustment', requesterIsFounder: true });
  });
});

