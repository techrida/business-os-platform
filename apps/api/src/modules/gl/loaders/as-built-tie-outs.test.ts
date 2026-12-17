// Unit tests of the tie-out group fold (P7 unit F07, section 11, tests G1 and G2). The fold must return the two
// totals only when every per-party group agrees; a per-party difference shows even when the totals match.
import { Dec } from '@bos/money-rules';
import { describe, expect, it } from 'vitest';

import { foldGroupTieOut } from './as-built-tie-outs';

const group = (key: string, ledger: string, records: string) => ({
  key,
  ledger: new Dec(ledger),
  records: new Dec(records),
});

describe('foldGroupTieOut', () => {
  it('G1 matching groups give the two totals', () => {
    const result = foldGroupTieOut([
      group('NPR:customer-a', '100.00', '100.00'),
      group('NPR:customer-b', '50.00', '50.00'),
    ]);

    expect(result).toEqual({ left: '150.00', right: '150.00', explainedBy: null });
  });

  it('G2 a per-party difference shows even when totals match', () => {
    const result = foldGroupTieOut([
      group('NPR:customer-a', '100.00', '50.00'),
      group('NPR:customer-b', '50.00', '100.00'),
    ]);

    expect(result).toEqual({ left: '100.00', right: '50.00', explainedBy: null });
  });

  it('G3 a role difference shows when the net of the roles still matches', () => {
    const result = foldGroupTieOut([
      group('ap_control:NPR:vendor', '100.00', '90.00'),
      group('vendor_advances:NPR:vendor', '-40.00', '-30.00'),
    ]);

    expect(result).toEqual({ left: '100.00', right: '90.00', explainedBy: null });
  });

  it('G4 agreeing roles fold to the signed net, and a zero group is dropped', () => {
    const result = foldGroupTieOut([
      group('ap_control:NPR:vendor', '100.00', '100.00'),
      group('vendor_advances:NPR:vendor', '-40.00', '-40.00'),
      group('NPR:nobody', '0.00', '0.00'),
    ]);

    expect(result).toEqual({ left: '60.00', right: '60.00', explainedBy: null });
  });
});
