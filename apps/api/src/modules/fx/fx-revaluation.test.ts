import { describe, expect, it } from 'vitest';

import {
  bankBalance,
  componentOf,
  openItemThrough,
  pickRate,
  revalue,
  revaluationTotals,
} from './fx-revaluation.js';

describe('FX revaluation rules', () => {
  it('uses F07 frozen NPR consumption while allocation amounts determine the foreign balance', () => {
    const result = openItemThrough(
      { amount: '1000.00', amountNpr: '133000.00' },
      [
        {
          id: 'alloc-1',
          amount: '400.00',
          date: '2026-08-10',
          reversesAllocationId: null,
          consumedNpr: '53200.00',
        },
      ],
      '2026-08-16',
    );

    if (!result.ok) throw new Error(result.reason);
    expect([result.amount.toFixed(2), result.npr.toFixed(2)]).toEqual(['600.00', '79800.00']);
  });

  it('reverses the exact verified parent take', () => {
    const result = openItemThrough(
      { amount: '1000.00', amountNpr: '133000.00' },
      [
        {
          id: 'alloc-1',
          amount: '250.00',
          date: '2026-08-10',
          reversesAllocationId: null,
          consumedNpr: '33250.00',
        },
        {
          id: 'reversal-1',
          amount: '-250.00',
          date: '2026-08-12',
          reversesAllocationId: 'alloc-1',
          consumedNpr: '-33250.00',
        },
      ],
      '2026-08-16',
    );

    expect(result.ok).toBe(true);
    if (result.ok)
      expect([result.amount.toFixed(2), result.npr.toFixed(2)]).toEqual(['1000.00', '133000.00']);
  });

  it('excludes rows after the period-end cutoff before checking their consumption', () => {
    const result = openItemThrough(
      { amount: '1000.00', amountNpr: '133000.00' },
      [
        {
          id: 'alloc-after-period-end',
          amount: '1000.00',
          date: '2026-08-20',
          reversesAllocationId: null,
          consumedNpr: null,
        },
      ],
      '2026-08-16',
    );

    expect(result.ok).toBe(true);
    if (result.ok)
      expect([result.amount.toFixed(2), result.npr.toFixed(2)]).toEqual(['1000.00', '133000.00']);
  });

  it('refuses a related pre-cutoff allocation whose frozen or legacy take cannot be proven', () => {
    const result = openItemThrough(
      { amount: '1000.00', amountNpr: '133000.00' },
      [
        {
          id: 'unresolved-alloc',
          amount: '400.00',
          date: '2026-08-10',
          reversesAllocationId: null,
          consumedNpr: null,
        },
      ],
      '2026-08-16',
    );

    expect(result).toEqual({
      ok: false,
      reason: 'Allocation unresolved-alloc has no verified NPR take',
    });
  });

  it('refuses a reversal whose take is not the exact inverse of its parent', () => {
    const result = openItemThrough(
      { amount: '1000.00', amountNpr: '133000.00' },
      [
        {
          id: 'alloc-1',
          amount: '250.00',
          date: '2026-08-10',
          reversesAllocationId: null,
          consumedNpr: '33250.00',
        },
        {
          id: 'reversal-1',
          amount: '-250.00',
          date: '2026-08-12',
          reversesAllocationId: 'alloc-1',
          consumedNpr: '-33249.99',
        },
      ],
      '2026-08-16',
    );

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain('not the verified inverse');
  });

  it('a dearer dollar is a receivable gain, a payable loss and a bank gain', () => {
    expect(revalue({ openAmount: '1000.00', carryingNpr: '133000.00', rateNpr: '135.50' })).toEqual(
      {
        revaluedNpr: '135500.00',
        differenceNpr: '2500.00',
      },
    );
    expect(componentOf('receivable', '2500.00')).toEqual({ key: 'ar_gain', amount: '2500.00' });

    expect(revalue({ openAmount: '500.00', carryingNpr: '66500.00', rateNpr: '135.50' })).toEqual({
      revaluedNpr: '67750.00',
      differenceNpr: '1250.00',
    });
    expect(componentOf('payable', '1250.00')).toEqual({ key: 'ap_loss', amount: '1250.00' });

    expect(revalue({ openAmount: '2000.00', carryingNpr: '266000.00', rateNpr: '135.50' })).toEqual(
      {
        revaluedNpr: '271000.00',
        differenceNpr: '5000.00',
      },
    );
    expect(componentOf('bank', '5000.00')).toEqual({ key: 'bank_gain', amount: '5000.00' });
  });

  it('INR on its peg revalues to zero', () => {
    expect(revalue({ openAmount: '10000.00', carryingNpr: '16000.00', rateNpr: '1.6' })).toEqual({
      revaluedNpr: '16000.00',
      differenceNpr: '0.00',
    });
    expect(componentOf('receivable', '0.00')).toBeNull();
  });

  it('the sign of a loss and a gain on each side', () => {
    expect(revalue({ openAmount: '600.00', carryingNpr: '79800.00', rateNpr: '132.25' })).toEqual({
      revaluedNpr: '79350.00',
      differenceNpr: '-450.00',
    });
    expect(componentOf('receivable', '-450.00')).toEqual({ key: 'ar_loss', amount: '450.00' });

    expect(revalue({ openAmount: '500.00', carryingNpr: '66500.00', rateNpr: '132.00' })).toEqual({
      revaluedNpr: '66000.00',
      differenceNpr: '-500.00',
    });
    expect(componentOf('payable', '-500.00')).toEqual({ key: 'ap_gain', amount: '500.00' });

    expect(revalue({ openAmount: '2000.00', carryingNpr: '266000.00', rateNpr: '132.00' })).toEqual(
      {
        revaluedNpr: '264000.00',
        differenceNpr: '-2000.00',
      },
    );
    expect(componentOf('bank', '-2000.00')).toEqual({ key: 'bank_loss', amount: '2000.00' });
  });

  it('rounds half up once', () => {
    expect(
      revalue({ openAmount: '333.33', carryingNpr: '44332.89', rateNpr: '133.123456' }),
    ).toEqual({
      revaluedNpr: '44374.04',
      differenceNpr: '41.15',
    });
    expect(componentOf('payable', '41.15')).toEqual({ key: 'ap_loss', amount: '41.15' });
  });

  it('totals and the bank balance', () => {
    expect(
      revaluationTotals([
        { side: 'receivable', differenceNpr: '2500.00' },
        { side: 'payable', differenceNpr: '1250.00' },
        { side: 'bank', differenceNpr: '5000.00' },
        { side: 'receivable', differenceNpr: '0.00' },
      ]),
    ).toEqual({ gainNpr: '7500.00', lossNpr: '1250.00' });

    expect(
      bankBalance('USD', [
        { currency: 'USD', amount: '2000.00', debitNpr: '266000.00', creditNpr: '0.00' },
        { currency: 'USD', amount: '500.00', debitNpr: '0.00', creditNpr: '66750.00' },
        { currency: 'NPR', amount: '1000.00', debitNpr: '1000.00', creditNpr: '0.00' },
      ]),
    ).toEqual({ openAmount: '1500.00', carryingNpr: '200250.00' });
  });

  it('picks the newest rate on or before the day and refuses a stale one', () => {
    const rates = [
      { rateDate: '2026-11-10', rateNpr: '135.50' },
      { rateDate: '2026-11-14', rateNpr: '136.00' },
      { rateDate: '2026-11-20', rateNpr: '137.00' },
    ];
    expect(pickRate(rates, '2026-11-15', 7)).toBe(rates[1]);
    expect(pickRate(rates, '2026-11-30', 7)).toBeNull();
    expect(pickRate(rates, '2026-11-30', undefined)).toBe(rates[2]);
    expect(pickRate(rates, '2026-11-05', undefined)).toBeNull();
  });
});
