// SPDX-License-Identifier: AGPL-3.0-only
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  CalendarDateError,
  MAX_DAY_NUMBER,
  MIN_DAY_NUMBER,
  addDays,
  addMonths,
  calendarDateFromDayNumber,
  calendarDaysBetween,
  compareTimestamps,
  dayNumberFromCalendarDate,
  dayNumberFromParts,
  daysInMonth,
  formatDayNumber,
  isLeapYear,
  normalizeCalendarDate,
  parseCalendarDate,
  parseDayNumber,
  parseTimestamp,
  timestampSortKey,
  toDayNumber,
  weekdayOfDayNumber,
} from './calendar-date.js';
import type { ParsedTimestamp } from './calendar-date.js';

// Oracle: UTC milliseconds built with setUTCFullYear, which (unlike Date.UTC) keeps years 0-99.
const oracleDayNumber = (year: number, monthIndex: number, day: number): number => {
  const date = new Date(0);
  date.setUTCFullYear(year, monthIndex, day);
  return Math.round(date.getTime() / 86_400_000);
};

describe('day numbers', () => {
  it('anchors 1970-01-01 at 0 and covers 0000-01-01..9999-12-31', () => {
    expect(dayNumberFromCalendarDate({ year: 1970, month: 1, day: 1 })).toBe(0);
    expect(formatDayNumber(MIN_DAY_NUMBER)).toBe('0000-01-01');
    expect(formatDayNumber(MAX_DAY_NUMBER)).toBe('9999-12-31');
  });

  it('matches a UTC oracle for every supported date (property)', () => {
    fc.assert(
      fc.property(fc.integer({ min: MIN_DAY_NUMBER, max: MAX_DAY_NUMBER }), (dayNumber) => {
        const { year, month, day } = calendarDateFromDayNumber(dayNumber);
        expect(oracleDayNumber(year, month - 1, day)).toBe(dayNumber);
        expect(dayNumberFromCalendarDate({ year, month, day })).toBe(dayNumber);
      }),
      { numRuns: 5000 },
    );
  });

  it('formats every date with a 4-digit year that sorts as a string (property)', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: MIN_DAY_NUMBER, max: MAX_DAY_NUMBER }),
        fc.integer({ min: MIN_DAY_NUMBER, max: MAX_DAY_NUMBER }),
        (a, b) => {
          const fa = formatDayNumber(a);
          const fb = formatDayNumber(b);
          expect(fa).toMatch(/^\d{4}-\d{2}-\d{2}$/);
          expect(Math.sign(fa.localeCompare(fb))).toBe(Math.sign(a - b));
        },
      ),
    );
  });

  it('knows leap years and month lengths', () => {
    expect(isLeapYear(2000)).toBe(true);
    expect(isLeapYear(1900)).toBe(false);
    expect(isLeapYear(2024)).toBe(true);
    expect(isLeapYear(0)).toBe(true);
    expect(daysInMonth(2024, 2)).toBe(29);
    expect(daysInMonth(2023, 2)).toBe(28);
    expect(daysInMonth(2023, 4)).toBe(30);
    expect(daysInMonth(2023, 12)).toBe(31);
  });

  it('gives weekdays with 1970-01-01 a Thursday, also before 1970', () => {
    expect(weekdayOfDayNumber(0)).toBe(4);
    expect(weekdayOfDayNumber(toDayNumber('2024-03-10'))).toBe(0);
    expect(weekdayOfDayNumber(toDayNumber('0001-01-01'))).toBe(1);
    expect(weekdayOfDayNumber(toDayNumber('1969-12-31'))).toBe(3);
  });

  it('rejects invalid calendar records', () => {
    expect(() => dayNumberFromCalendarDate({ year: 2023, month: 2, day: 29 })).toThrow(
      CalendarDateError,
    );
    expect(() => dayNumberFromCalendarDate({ year: 10_000, month: 1, day: 1 })).toThrow(
      CalendarDateError,
    );
    expect(() => dayNumberFromCalendarDate({ year: -1, month: 1, day: 1 })).toThrow(
      CalendarDateError,
    );
    expect(() => dayNumberFromCalendarDate({ year: 2024, month: 1.5, day: 1 })).toThrow(
      CalendarDateError,
    );
  });
});

describe('years 0000-0099 (the Date.UTC 1900 shift)', () => {
  it('counts calendar days exactly with no 1900-year shift', () => {
    expect(calendarDaysBetween('0000-01-01', '0001-01-01')).toBe(366);
    expect(calendarDaysBetween('0099-12-31', '0100-01-01')).toBe(1);
    expect(calendarDaysBetween('0050-06-15', '1950-06-15')).toBe(
      oracleDayNumber(1950, 5, 15) - oracleDayNumber(50, 5, 15),
    );
    // Date.UTC would treat year 50 as 1950 and give 0 here.
    expect(calendarDaysBetween('0050-06-15', '1950-06-15')).toBeGreaterThan(690_000);
  });

  it('round-trips every day of years 0-99 through strings', () => {
    for (let dn = toDayNumber('0000-01-01'); dn <= toDayNumber('0099-12-31'); dn += 1) {
      const text = formatDayNumber(dn);
      expect(toDayNumber(text)).toBe(dn);
      expect(text.slice(0, 2)).toBe('00');
    }
  });

  it('builds dates from parts with overflow but no century shift', () => {
    expect(formatDayNumber(dayNumberFromParts(5, 0, 1))).toBe('0005-01-01');
    expect(formatDayNumber(dayNumberFromParts(99, 12, 1))).toBe('0100-01-01');
    expect(formatDayNumber(dayNumberFromParts(1, -1, 1))).toBe('0000-12-01');
  });
});

describe('year 9999 overflow guard', () => {
  it('throws instead of rolling into a 5-digit year', () => {
    const last = toDayNumber('9999-12-31');
    expect(() => addDays(last, 1)).toThrow(CalendarDateError);
    expect(() => addMonths(toDayNumber('9999-12-15'), 1)).toThrow(CalendarDateError);
    expect(() => dayNumberFromParts(9999, 12, 1)).toThrow(CalendarDateError);
    expect(() => calendarDateFromDayNumber(MAX_DAY_NUMBER + 1)).toThrow(CalendarDateError);
    expect(() => formatDayNumber(MAX_DAY_NUMBER + 1)).toThrow(CalendarDateError);
  });

  it('throws below year 0000', () => {
    expect(() => addDays(toDayNumber('0000-01-01'), -1)).toThrow(CalendarDateError);
    expect(() => addMonths(toDayNumber('0000-01-31'), -1)).toThrow(CalendarDateError);
  });

  it('rejects 5-digit, signed and 2-digit years when parsing', () => {
    for (const text of ['10000-01-01', '+010000-01-01', '-0001-01-01', '99-01-01', '999-01-01']) {
      expect(parseDayNumber(text)).toBeNull();
    }
  });

  it('keeps every reachable result inside the range (property)', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: MIN_DAY_NUMBER, max: MAX_DAY_NUMBER }),
        fc.integer({ min: -4_000_000, max: 4_000_000 }),
        (start, delta) => {
          try {
            const result = addDays(start, delta);
            expect(formatDayNumber(result)).toMatch(/^\d{4}-\d{2}-\d{2}$/);
          } catch (error) {
            expect(error).toBeInstanceOf(CalendarDateError);
            expect(start + delta < MIN_DAY_NUMBER || start + delta > MAX_DAY_NUMBER).toBe(true);
          }
        },
      ),
    );
  });
});

describe('parsing', () => {
  it('reads date-only strings as that calendar day', () => {
    expect(normalizeCalendarDate('2024-03-10')).toBe('2024-03-10');
    expect(parseCalendarDate('2024-02-29')).toEqual({ year: 2024, month: 2, day: 29 });
  });

  it('keeps offsetless timestamps on the written day, whatever the time', () => {
    expect(normalizeCalendarDate('2024-03-10T00:00:00')).toBe('2024-03-10');
    expect(normalizeCalendarDate('2024-03-10T23:59:59')).toBe('2024-03-10');
    expect(normalizeCalendarDate('2024-09-08T00:30')).toBe('2024-09-08');
    expect(normalizeCalendarDate('2024-11-03 01:30:00')).toBe('2024-11-03');
  });

  it('truncates fractional seconds of any length without changing the day', () => {
    expect(normalizeCalendarDate('2024-12-31T23:59:59.9999999')).toBe('2024-12-31');
    expect(normalizeCalendarDate('2024-12-31T23:59:59.999999999999Z', { offsetMode: 'utc' })).toBe(
      '2024-12-31',
    );
    expect(parseTimestamp('2024-01-01T10:00:00.123456')?.secondOfDay).toBe(36_000);
    expect(parseTimestamp('2024-01-01T10:00:00,5')?.secondOfDay).toBe(36_000);
    expect(normalizeCalendarDate('9999-12-31T23:59:59.999999')).toBe('9999-12-31');
  });

  it('trims a long run of zeros in a fraction in linear time', () => {
    const zeros = '0'.repeat(100_000);
    const start = performance.now();
    expect(parseTimestamp(`2024-01-01T10:00:00.5${zeros}`)?.fractionDigits).toBe('5');
    expect(parseTimestamp(`2024-01-01T10:00:00.${zeros}`)?.fractionDigits).toBe('');
    // Zeros followed by a non-zero digit: a /0+$/ trim retries from every zero.
    expect(parseTimestamp(`2024-01-01T10:00:00.${zeros}1`)?.fractionDigits).toBe(`${zeros}1`);
    expect(parseTimestamp(`2024-01-01T10:00:00.${zeros}1Z`)?.fractionDigits).toBe(`${zeros}1`);
    expect(performance.now() - start).toBeLessThan(100);
  });

  it('uses the written date for offset timestamps by default and the UTC date on request', () => {
    expect(normalizeCalendarDate('2024-03-10T23:30:00-05:00')).toBe('2024-03-10');
    expect(normalizeCalendarDate('2024-03-10T23:30:00-05:00', { offsetMode: 'utc' })).toBe(
      '2024-03-11',
    );
    expect(normalizeCalendarDate('2024-03-10T02:00:00+05:45', { offsetMode: 'utc' })).toBe(
      '2024-03-09',
    );
    expect(normalizeCalendarDate('2024-03-10T12:00:00Z', { offsetMode: 'utc' })).toBe('2024-03-10');
    expect(parseTimestamp('2024-03-10T12:00:00+0545')?.offsetMinutes).toBe(345);
    expect(parseTimestamp('2024-03-10T12:00:00-03')?.offsetMinutes).toBe(-180);
  });

  it('returns null rather than leaving the range through a UTC shift', () => {
    expect(parseDayNumber('9999-12-31T23:00:00-05:00', { offsetMode: 'utc' })).toBeNull();
    expect(parseDayNumber('0000-01-01T01:00:00+05:00', { offsetMode: 'utc' })).toBeNull();
  });

  it('rejects malformed strings', () => {
    for (const text of [
      '',
      '2024-1-01',
      '2024-13-01',
      '2024-02-30',
      '2023-02-29',
      '2024-01-01T24:00:00',
      '2024-01-01T10:60',
      '2024-01-01T10:00:60',
      '2024-01-01T10:00:00+24:00',
      '2024-01-01T10:00:00+05:60',
      '2024-01-01Z',
      '2024-01-01T',
      ' 2024-01-01',
      '2024-01-01 ',
      '2024/01/01',
      'not a date',
    ]) {
      expect(parseDayNumber(text), text).toBeNull();
    }
    expect(() => toDayNumber('2024-02-30')).toThrow(CalendarDateError);
  });

  it('orders timestamps by instant', () => {
    const key = (text: string): number => {
      const parsed = parseTimestamp(text);
      if (!parsed) throw new Error(text);
      return timestampSortKey(parsed);
    };
    expect(key('2024-01-01T10:00:00+05:45')).toBeLessThan(key('2024-01-01T10:00:00Z'));
    expect(key('2024-01-01')).toBe(key('2024-01-01T00:00:00'));
  });
});

describe('month arithmetic', () => {
  it('overflows like Date#setMonth', () => {
    expect(formatDayNumber(addMonths(toDayNumber('2024-03-31'), -1))).toBe('2024-03-02');
    expect(formatDayNumber(addMonths(toDayNumber('2023-03-31'), -1))).toBe('2023-03-03');
    expect(formatDayNumber(addMonths(toDayNumber('2024-01-31'), 1))).toBe('2024-03-02');
    expect(formatDayNumber(addMonths(toDayNumber('2024-11-15'), 6))).toBe('2025-05-15');
    expect(formatDayNumber(dayNumberFromParts(2024, 2, 0))).toBe('2024-02-29');
  });

  it('agrees with a UTC Date oracle (property)', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 100, max: 9000 }),
        fc.integer({ min: 0, max: 11 }),
        fc.integer({ min: 1, max: 31 }),
        fc.integer({ min: -60, max: 60 }),
        (year, monthIndex, day, months) => {
          const expected = oracleDayNumber(year, monthIndex + months, day);
          expect(dayNumberFromParts(year, monthIndex + months, day)).toBe(expected);
        },
      ),
    );
  });
});

describe('sub-second timestamps', () => {
  const parse = (text: string): ParsedTimestamp => {
    const parsed = parseTimestamp(text);
    if (!parsed) throw new Error(text);
    return parsed;
  };
  const compare = (a: string, b: string): number => compareTimestamps(parse(a), parse(b));

  it('orders timestamps in the same second by their fraction', () => {
    expect(compare('2024-01-01T08:00:00.9Z', '2024-01-01T08:00:00.1Z')).toBe(1);
    expect(compare('2024-01-01T08:00:00.1Z', '2024-01-01T08:00:00.9Z')).toBe(-1);
    // Different fraction lengths: .9 is later than .10, and .10 equals .1.
    expect(compare('2024-01-01T08:00:00.9Z', '2024-01-01T08:00:00.10Z')).toBe(1);
    expect(compare('2024-01-01T08:00:00.10Z', '2024-01-01T08:00:00.1Z')).toBe(0);
    expect(compare('2024-01-01T08:00:00Z', '2024-01-01T08:00:00.000Z')).toBe(0);
    expect(compare('2024-01-01T08:00:00.123456789Z', '2024-01-01T08:00:00.1234567891Z')).toBe(-1);
  });

  it('normalizes offsets before comparing fractions', () => {
    expect(compare('2024-01-01T09:00:00.5+01:00', '2024-01-01T08:00:00.25Z')).toBe(1);
    expect(compare('2024-01-01T09:00:00.25+01:00', '2024-01-01T08:00:00.5Z')).toBe(-1);
    expect(compare('2024-01-01T09:00:00.5+01:00', '2024-01-01T08:00:00.50Z')).toBe(0);
    // Whole seconds still decide first.
    expect(compare('2024-01-01T08:00:01.1Z', '2024-01-01T08:00:00.9Z')).toBe(1);
  });

  it('keeps whole seconds for day arithmetic', () => {
    expect(parse('2024-01-01T10:00:00.999').secondOfDay).toBe(36_000);
    expect(parse('2024-01-01T10:00:00.500').fractionDigits).toBe('5');
    expect(parse('2024-01-01').fractionDigits).toBe('');
  });
});
