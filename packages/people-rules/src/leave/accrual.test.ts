import { describe, expect, it } from 'vitest';

import {
  type AccrualEmployee,
  addDays,
  capCredit,
  carriedDaysToExpire,
  carryExpiryDay,
  carryForward,
  dayCount,
  employedDays,
  fromHundredths,
  isEligible,
  prorate,
  toHundredths,
} from './accrual.js';

const person = (over: Partial<AccrualEmployee> = {}): AccrualEmployee => ({
  joinDate: '2020-01-01',
  exitDate: null,
  gender: 'female',
  employmentType: 'permanent',
  ...over,
});

describe('leave accrual', () => {
  it('hundredths round-trip and day counts', () => {
    expect(toHundredths('12.5')).toBe(1250);
    expect(toHundredths('-0.25')).toBe(-25);
    expect(toHundredths('3')).toBe(300);
    expect(() => toHundredths('1.234')).toThrow(RangeError);
    expect(fromHundredths(1250)).toBe('12.50');
    expect(fromHundredths(-25)).toBe('-0.25');
    expect(fromHundredths(0)).toBe('0.00');
    expect(dayCount('2026-12-30', '2027-01-02')).toBe(4);
    expect(dayCount('2026-12-07', '2026-12-06')).toBe(0);
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
  });

  it('proration by employed days rounds half up', () => {
    expect(prorate(150, 30, 30)).toBe(150);
    expect(prorate(150, 15, 30)).toBe(75);
    // 150 x 1 / 31 = 4.84, which rounds to 5.
    expect(prorate(150, 1, 31)).toBe(5);
    expect(prorate(100, 0, 30)).toBe(0);
    expect(prorate(1800, 183, 365)).toBe(902);
  });

  it('employed days and eligibility', () => {
    const joiner = person({ joinDate: '2026-11-16' });
    const noJoinDate = person({ joinDate: null });
    const leaver = person({ joinDate: '2020-01-01', exitDate: '2026-11-10' });
    expect(employedDays(joiner, '2026-11-01', '2026-11-30')).toBe(15);
    expect(employedDays(noJoinDate, '2026-11-01', '2026-11-30')).toBe(30);
    expect(employedDays(leaver, '2026-11-01', '2026-11-30')).toBe(10);

    expect(isEligible({ genders: ['female'] }, person({ gender: 'male' }), '2026-11-30')).toBe(
      false,
    );
    expect(
      isEligible(
        { employmentTypes: ['permanent'] },
        person({ employmentType: 'contract' }),
        '2026-11-30',
      ),
    ).toBe(false);
    expect(isEligible({ minServiceDays: 90 }, noJoinDate, '2026-11-30')).toBe(false);
    expect(
      isEligible({ minServiceDays: 30 }, person({ joinDate: '2026-10-01' }), '2026-11-30'),
    ).toBe(true);
    expect(isEligible({}, person({ gender: null, employmentType: null }), '2026-11-30')).toBe(true);
  });

  it('the balance cap limits each credit', () => {
    expect(capCredit(150, 1400, 1500)).toBe(100);
    expect(capCredit(150, 1500, 1500)).toBe(0);
    expect(capCredit(150, 1600, 1500)).toBe(0);
    expect(capCredit(150, 0, null)).toBe(150);
  });

  it('carry-forward splits the balance at the cap', () => {
    expect(carryForward(1200, 500)).toEqual({ carry: 500, expire: 700 });
    expect(carryForward(300, 500)).toEqual({ carry: 300, expire: 0 });
    expect(carryForward(1200, null)).toEqual({ carry: 1200, expire: 0 });
    expect(carryForward(-100, 500)).toEqual({ carry: 0, expire: 0 });
    expect(carryForward(1200, 0)).toEqual({ carry: 0, expire: 1200 });
  });

  it('carried days expire unless used first', () => {
    const fakeMonthOf = (day: string) => {
      if (day !== '2026-07-17') throw new Error(`unexpected day ${day}`);
      return { bsYear: 2083, bsMonth: 4 };
    };
    const fakeMonthStart = (bsYear: number, bsMonth: number) => {
      if (bsYear !== 2083 || bsMonth !== 7)
        throw new Error(`unexpected month ${bsYear}-${bsMonth}`);
      return '2026-10-18';
    };
    expect(carryExpiryDay('2026-07-17', 3, fakeMonthStart, fakeMonthOf)).toBe('2026-10-18');
    expect(carryExpiryDay('2026-07-17', null, fakeMonthStart, fakeMonthOf)).toBeNull();
    expect(carriedDaysToExpire(500, 200, 900)).toBe(300);
    expect(carriedDaysToExpire(500, 600, 900)).toBe(0);
    expect(carriedDaysToExpire(500, 0, 300)).toBe(300);
  });
});
