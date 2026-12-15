import { describe, expect, it } from 'vitest';

import {
  bsMonthKeyOf,
  currentBsMonthKey,
  parseBsMonthKey,
  shiftBsMonthKey,
} from './team-leave-month';

describe('team leave month helpers (M1)', () => {
  it('parses only in-range BS month keys', () => {
    expect(parseBsMonthKey('2083-08')).toEqual({ bsYear: 2083, bsMonth: 8 });
    expect(parseBsMonthKey('2083-13')).toBeNull();
    expect(parseBsMonthKey('2083-8')).toBeNull();
    expect(parseBsMonthKey('1999-12')).toBeNull();
    expect(parseBsMonthKey(undefined)).toBeNull();
  });

  it('moves between months and stays inside the supported years', () => {
    expect(shiftBsMonthKey('2083-01', -1)).toBe('2082-12');
    expect(shiftBsMonthKey('2083-12', 1)).toBe('2084-01');
    expect(shiftBsMonthKey('2000-01', -1)).toBeNull();
    expect(shiftBsMonthKey('2090-12', 1)).toBeNull();
  });

  it('formats month keys and derives today in Kathmandu', () => {
    expect(bsMonthKeyOf(2083, 4)).toBe('2083-04');
    expect(currentBsMonthKey(new Date('2026-12-07T06:00:00.000Z'))).toBe('2083-08');
  });
});
