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
});
