import { allocationFx, Dec } from '@bos/money-rules';
import { describe, expect, it } from 'vitest';

import {
  allocationNpr,
  consumptionForPosting,
  fxPostingKind,
  isOffsetAllocation,
  parseAllocationConsumption,
  reversalIdentity,
  reverseAllocationNpr,
} from './allocation-npr';

describe('allocation NPR snapshots', () => {
  it("N1 freezes each item's NPR take even when the two source rates differ", () => {
    const pair = allocationNpr({ v: 1, debitNpr: '13350.00', creditNpr: '13400.00' });
    expect(pair.debitSideNpr.toFixed(2)).toBe('13350.00');
    expect(pair.creditSideNpr.toFixed(2)).toBe('13400.00');
  });

  it('N2 preserves the exact gain/loss difference represented by the frozen pair', () => {
    const pair = allocationNpr({ v: 1, debitNpr: '13350.00', creditNpr: '13400.00' });
    expect(pair.creditSideNpr.minus(pair.debitSideNpr).toFixed(2)).toBe('50.00');
  });

  it('N3 permits a positive document allocation to consume zero NPR', () => {
    const pair = allocationNpr({ v: 1, debitNpr: '0.00', creditNpr: '0.00' });
    expect(pair.debitSideNpr.toFixed(2)).toBe('0.00');
    expect(pair.creditSideNpr.toFixed(2)).toBe('0.00');
  });

  it('N4 refuses to infer a historic take from event timestamps or allocation ids', () => {
    expect(() => allocationNpr(undefined)).toThrow('allocation consumption is malformed');
    expect(() => allocationNpr({ v: 1, unresolved: 'legacy_order_unproven' })).toThrow(
      'allocation consumption is unresolved: legacy_order_unproven',
    );
  });

  it('N5 returns exactly the original pair with its signs reversed', () => {
    const parent = { v: 1 as const, debitNpr: '1.33', creditNpr: '1.34' };
    const reversal = reverseAllocationNpr(parent);
    expect(reversal).toEqual({ v: 1, debitNpr: '-1.33', creditNpr: '-1.34' });
    expect(reverseAllocationNpr(reversal)).toEqual(parent);
    expect(reversalIdentity(parent, { consumption: reversal })).toBe('exact');
    expect(reversalIdentity(parent, {})).toBe('absent');
    expect(reversalIdentity(parent, { consumption: { v: 1, debitNpr: '-1.34', creditNpr: '-1.33' } })).toBe(
      'conflict',
    );
  });

  it('N4b does not invent a take when the consumption key is absent or unresolved', () => {
    expect(consumptionForPosting({})).toEqual({ ok: false, cause: 'legacy_order_unproven' });
    expect(consumptionForPosting(null)).toEqual({ ok: false, cause: 'legacy_order_unproven' });
    expect(consumptionForPosting({ consumption: { v: 1, unresolved: 'conflicting_postings' } })).toEqual({
      ok: false,
      cause: 'conflicting_postings',
    });
    expect(consumptionForPosting({ consumption: { v: 1, debitNpr: '1.33', creditNpr: '1.34' } })).toEqual({
      ok: true,
      consumption: { v: 1, debitNpr: '1.33', creditNpr: '1.34' },
    });
  });

  it('equal source rates leave the NPR difference as rounding, not realized FX', () => {
    expect(fxPostingKind('133.47', '133.470', new Dec('1.33'), new Dec('1.34'))).toBe('residual');
    expect(fxPostingKind('133.50', '134.00', new Dec('13350.00'), new Dec('13400.00'))).toBe('gain');
    expect(fxPostingKind('134.00', '133.50', new Dec('13400.00'), new Dec('13350.00'))).toBe('loss');
    expect(fxPostingKind('133.47', '133.47', new Dec('1.34'), new Dec('1.34'))).toBe('none');
  });

  it('N8 preserves the late same-rate USD 0.02 split as NPR 1.33 then 1.34', () => {
    const first = allocationFx(new Dec('0.01'), '133.47', '133.47', {
      item: { amount: new Dec('0.02'), npr: new Dec('2.67') },
      payment: { amount: new Dec('0.02'), npr: new Dec('2.67') },
    });
    expect([first.arCredit.toFixed(2), first.advanceDebit.toFixed(2)]).toEqual(['1.33', '1.33']);
    const second = allocationFx(new Dec('0.01'), '133.47', '133.47', {
      item: { amount: new Dec('0.01'), npr: new Dec('1.34') },
      payment: { amount: new Dec('0.01'), npr: new Dec('1.34') },
    });
    expect([second.arCredit.toFixed(2), second.advanceDebit.toFixed(2)]).toEqual(['1.34', '1.34']);
    expect(reverseAllocationNpr({ v: 1, debitNpr: '1.34', creditNpr: '1.34' })).toEqual({
      v: 1,
      debitNpr: '-1.34',
      creditNpr: '-1.34',
    });
  });

  it('N6 rejects incomplete, conflicting-sign, over-precision and unknown-version snapshots', () => {
    for (const invalid of [
      { v: 1, debitNpr: '1.33' },
      { v: 1, debitNpr: '1.33', creditNpr: '-1.34' },
      { v: 1, debitNpr: '1.333', creditNpr: '1.34' },
      { v: 2, debitNpr: '1.33', creditNpr: '1.34' },
      { v: 1, unresolved: 'legacy_order_unproven', debitNpr: '0.00' },
    ]) {
      expect(() => parseAllocationConsumption(invalid)).toThrow();
    }
  });

  it('N7 recognizes only same-source payment and vendor-payment offsets', () => {
    expect(isOffsetAllocation({ sourceType: 'payment' }, { sourceType: 'payment' })).toBe(true);
    expect(
      isOffsetAllocation({ sourceType: 'vendor_payment' }, { sourceType: 'vendor_payment' }),
    ).toBe(true);
    for (const [debit, credit] of [
      ['tax_invoice', 'payment'],
      ['credit_note', 'tax_invoice'],
      ['vendor_debit_note', 'vendor_bill'],
      ['vendor_payment', 'vendor_bill'],
    ]) {
      expect(isOffsetAllocation({ sourceType: debit! }, { sourceType: credit! })).toBe(false);
    }
  });
});
