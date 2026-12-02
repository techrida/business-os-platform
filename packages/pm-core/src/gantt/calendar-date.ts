// SPDX-License-Identifier: AGPL-3.0-only
// Business OS calendar-date core for the Gantt and filter code. It replaces the local-time `Date`
// helpers that Plane v1.5.1 (cefbcbc) uses in apps/web/components/gantt-chart/views/helpers.ts and
// packages/utils (getDate, addDaysToDate, findTotalDaysInRange).
//
// Every calendar date is an integer day number: days since 1970-01-01 in the proleptic Gregorian
// calendar. The conversions are pure integer arithmetic (no `Date`, no `Date.UTC`), so results do not
// depend on the process time zone, DST transitions, or the `Date.UTC` rule that maps years 0-99 to
// 1900-1999. Adjacent calendar days always differ by exactly one.

import { trimTrailingZeros } from '../utils/digits.js';

/** Integer count of days since 1970-01-01 (proleptic Gregorian). */
export type DayNumber = number;

/** A calendar date. `month` is 1-12 and `day` is 1-31. */
export interface CalendarDate {
  readonly year: number;
  readonly month: number;
  readonly day: number;
}

/** A calendar date as `YYYY-MM-DD`, a timestamp string, or a `CalendarDate` record. */
export type CalendarDateInput = string | CalendarDate;

/** How a timestamp with a `Z` or `±HH:MM` offset maps to a calendar day. */
export type TimestampOffsetMode =
  /** The date as written in the string, ignoring the offset (default). */
  | 'as-written'
  /** The UTC calendar date of the instant the timestamp names. */
  | 'utc';

export interface ParseCalendarDateOptions {
  readonly offsetMode?: TimestampOffsetMode;
}

/** A value outside 0000-01-01..9999-12-31, or a malformed date. */
export class CalendarDateError extends RangeError {
  override readonly name = 'CalendarDateError';
}

export const MIN_YEAR = 0;
export const MAX_YEAR = 9999;
const SECONDS_PER_DAY = 86_400;

export const isLeapYear = (year: number): boolean =>
  (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;

/** Days in a month. `month` is 1-12. */
export const daysInMonth = (year: number, month: number): number => {
  if (month === 2) return isLeapYear(year) ? 29 : 28;
  return month === 4 || month === 6 || month === 9 || month === 11 ? 30 : 31;
};

// Howard Hinnant's days_from_civil / civil_from_days, valid for every integer year.
const floorDiv = (a: number, b: number): number => Math.floor(a / b);

const daysFromCivilUnchecked = (year: number, month: number, day: number): DayNumber => {
  const y = month <= 2 ? year - 1 : year;
  const era = floorDiv(y, 400);
  const yoe = y - era * 400;
  const mp = (month + 9) % 12;
  const doy = floorDiv(153 * mp + 2, 5) + day - 1;
  const doe = yoe * 365 + floorDiv(yoe, 4) - floorDiv(yoe, 100) + doy;
  return era * 146_097 + doe - 719_468;
};

const civilFromDaysUnchecked = (dayNumber: DayNumber): CalendarDate => {
  const z = dayNumber + 719_468;
  const era = floorDiv(z, 146_097);
  const doe = z - era * 146_097;
  const yoe = floorDiv(
    doe - floorDiv(doe, 1460) + floorDiv(doe, 36_524) - floorDiv(doe, 146_096),
    365,
  );
  const doy = doe - (365 * yoe + floorDiv(yoe, 4) - floorDiv(yoe, 100));
  const mp = floorDiv(5 * doy + 2, 153);
  const day = doy - floorDiv(153 * mp + 2, 5) + 1;
  const month = mp < 10 ? mp + 3 : mp - 9;
  return { year: yoe + era * 400 + (month <= 2 ? 1 : 0), month, day };
};

/** Day number of 0000-01-01, the first supported date. */
export const MIN_DAY_NUMBER: DayNumber = daysFromCivilUnchecked(MIN_YEAR, 1, 1);
/** Day number of 9999-12-31, the last supported date. */
export const MAX_DAY_NUMBER: DayNumber = daysFromCivilUnchecked(MAX_YEAR, 12, 31);

export const isValidDayNumber = (value: number): value is DayNumber =>
  Number.isInteger(value) && value >= MIN_DAY_NUMBER && value <= MAX_DAY_NUMBER;

const assertDayNumber = (value: number): DayNumber => {
  if (!isValidDayNumber(value)) {
    throw new CalendarDateError(
      `Date is outside 0000-01-01..9999-12-31 (day number ${String(value)})`,
    );
  }
  return value;
};

export const isValidCalendarDate = (date: CalendarDate): boolean =>
  Number.isInteger(date.year) &&
  Number.isInteger(date.month) &&
  Number.isInteger(date.day) &&
  date.year >= MIN_YEAR &&
  date.year <= MAX_YEAR &&
  date.month >= 1 &&
  date.month <= 12 &&
  date.day >= 1 &&
  date.day <= daysInMonth(date.year, date.month);

/** Day number of a calendar date. Throws `CalendarDateError` for an invalid or out-of-range date. */
export const dayNumberFromCalendarDate = (date: CalendarDate): DayNumber => {
  if (!isValidCalendarDate(date)) {
    throw new CalendarDateError(
      `Invalid calendar date ${String(date.year)}-${String(date.month)}-${String(date.day)}`,
    );
  }
  return daysFromCivilUnchecked(date.year, date.month, date.day);
};

/**
 * The single conversion from a day number to a calendar date. Every path that produces a date (adding
 * days or months, extending a chart) goes through here, so nothing can leave 0000-01-01..9999-12-31.
 */
export const calendarDateFromDayNumber = (dayNumber: DayNumber): CalendarDate =>
  civilFromDaysUnchecked(assertDayNumber(dayNumber));

const pad = (value: number, width: number): string => String(value).padStart(width, '0');

/** `YYYY-MM-DD` with a 4-digit year. */
export const formatCalendarDate = (date: CalendarDate): string => {
  dayNumberFromCalendarDate(date);
  return `${pad(date.year, 4)}-${pad(date.month, 2)}-${pad(date.day, 2)}`;
};

/** `YYYY-MM-DD` of a day number. Every output sorts correctly as a string. */
export const formatDayNumber = (dayNumber: DayNumber): string =>
  formatCalendarDate(calendarDateFromDayNumber(dayNumber));

// `YYYY-MM-DD`, optionally followed by `THH:mm`, `:ss`, a fraction of any length, and `Z` or an offset.
// The year is exactly four digits: no sign, no five-digit years.
const DATE_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:[.,](\d+))?)?(Z|z|[+-]\d{2}(?::?\d{2})?)?)?$/;

export interface ParsedTimestamp {
  /** Calendar date as written in the string. */
  readonly date: CalendarDate;
  /** Whole seconds since midnight as written; the fraction is in `fractionDigits`. */
  readonly secondOfDay: number;
  /**
   * Digits of the fractional second with trailing zeros removed (`.50` gives `"5"`, none gives `""`).
   * Day arithmetic ignores it; `compareTimestamps` uses it to order timestamps in the same second.
   */
  readonly fractionDigits: string;
  /** Offset east of UTC in minutes, or `null` when the string has no offset. */
  readonly offsetMinutes: number | null;
}

/**
 * Strictly parses `YYYY-MM-DD` or an ISO-8601 style timestamp. Returns `null` for anything malformed
 * or out of range. Offsetless timestamps are wall-clock values and are never shifted by the local zone.
 */
export const parseTimestamp = (value: string): ParsedTimestamp | null => {
  const match = DATE_PATTERN.exec(value);
  if (!match) return null;
  const [, y, mo, d, h, mi, s, fraction, offset] = match;
  const date: CalendarDate = { year: Number(y), month: Number(mo), day: Number(d) };
  if (!isValidCalendarDate(date)) return null;
  const hours = h === undefined ? 0 : Number(h);
  const minutes = mi === undefined ? 0 : Number(mi);
  const seconds = s === undefined ? 0 : Number(s);
  if (hours > 23 || minutes > 59 || seconds > 59) return null;
  let offsetMinutes: number | null = null;
  if (offset !== undefined) {
    if (offset === 'Z' || offset === 'z') {
      offsetMinutes = 0;
    } else {
      const sign = offset.startsWith('-') ? -1 : 1;
      const digits = offset.slice(1).replace(':', '');
      const offsetHours = Number(digits.slice(0, 2));
      const offsetMins = digits.length > 2 ? Number(digits.slice(2)) : 0;
      if (offsetHours > 23 || offsetMins > 59) return null;
      offsetMinutes = sign * (offsetHours * 60 + offsetMins);
    }
  }
  return {
    date,
    secondOfDay: hours * 3600 + minutes * 60 + seconds,
    fractionDigits: trimTrailingZeros(fraction ?? ''),
    offsetMinutes,
  };
};

/**
 * Whole seconds since 1970-01-01T00:00 for ordering timestamps; offsetless values count as UTC. Two
 * timestamps in the same second share a key: order them with `compareTimestamps`.
 */
export const timestampSortKey = (parsed: ParsedTimestamp): number =>
  dayNumberFromCalendarDate(parsed.date) * SECONDS_PER_DAY +
  parsed.secondOfDay -
  (parsed.offsetMinutes ?? 0) * 60;

/**
 * Negative, zero or positive as `a` names an earlier, the same or a later instant than `b`, to any
 * fractional-second precision. Offsets are whole minutes, so they never change the fraction.
 */
export const compareTimestamps = (a: ParsedTimestamp, b: ParsedTimestamp): number => {
  const byWholeSecond = timestampSortKey(a) - timestampSortKey(b);
  if (byWholeSecond !== 0) return Math.sign(byWholeSecond);
  // Trailing zeros are stripped, so comparing the digit strings compares the fractions.
  if (a.fractionDigits === b.fractionDigits) return 0;
  return a.fractionDigits < b.fractionDigits ? -1 : 1;
};

/**
 * Day number of a `YYYY-MM-DD` or timestamp string, or `null` if it is malformed or out of range.
 * A timestamp keeps the date as written unless `offsetMode` is `'utc'`.
 */
export const parseDayNumber = (
  value: string,
  options: ParseCalendarDateOptions = {},
): DayNumber | null => {
  const parsed = parseTimestamp(value);
  if (!parsed) return null;
  const written = dayNumberFromCalendarDate(parsed.date);
  if (options.offsetMode !== 'utc' || parsed.offsetMinutes === null) return written;
  const shifted =
    written + Math.floor((parsed.secondOfDay - parsed.offsetMinutes * 60) / SECONDS_PER_DAY);
  return isValidDayNumber(shifted) ? shifted : null;
};

/** Calendar date of a string, or `null` if it is malformed or out of range. */
export const parseCalendarDate = (
  value: string,
  options: ParseCalendarDateOptions = {},
): CalendarDate | null => {
  const dayNumber = parseDayNumber(value, options);
  return dayNumber === null ? null : calendarDateFromDayNumber(dayNumber);
};

/** Day number of a string or record. Throws `CalendarDateError` for invalid input. */
export const toDayNumber = (
  input: CalendarDateInput,
  options: ParseCalendarDateOptions = {},
): DayNumber => {
  if (typeof input !== 'string') return dayNumberFromCalendarDate(input);
  const dayNumber = parseDayNumber(input, options);
  if (dayNumber === null)
    throw new CalendarDateError(`Invalid date string ${JSON.stringify(input)}`);
  return dayNumber;
};

/** Normalizes a date string or record to `YYYY-MM-DD`. */
export const normalizeCalendarDate = (
  input: CalendarDateInput,
  options: ParseCalendarDateOptions = {},
): string => formatDayNumber(toDayNumber(input, options));

/** Adds whole days. Throws `CalendarDateError` when the result leaves 0000-01-01..9999-12-31. */
export const addDays = (dayNumber: DayNumber, days: number): DayNumber => {
  if (!Number.isInteger(days)) throw new CalendarDateError(`Day offset must be an integer`);
  return assertDayNumber(assertDayNumber(dayNumber) + days);
};

/**
 * Builds a date the way `new Date(year, monthIndex, day)` does, including overflow (month 12 is
 * January of the next year, day 0 is the last day of the previous month), but without the local
 * zone. `monthIndex` is 0-based to match that constructor.
 */
export const dayNumberFromParts = (year: number, monthIndex: number, day: number): DayNumber => {
  if (![year, monthIndex, day].every(Number.isInteger)) {
    throw new CalendarDateError('Year, month and day must be integers');
  }
  const totalMonths = year * 12 + monthIndex;
  const y = floorDiv(totalMonths, 12);
  const m = totalMonths - y * 12 + 1;
  return assertDayNumber(daysFromCivilUnchecked(y, m, 1) + day - 1);
};

/**
 * Shifts by whole months keeping the day of month, overflowing like `Date#setMonth` (Mar 31 minus
 * one month is Mar 2 or 3). Throws `CalendarDateError` when the result is out of range.
 */
export const addMonths = (dayNumber: DayNumber, months: number): DayNumber => {
  const { year, month, day } = calendarDateFromDayNumber(dayNumber);
  return dayNumberFromParts(year, month - 1 + months, day);
};

/** First day of the month `months` away from the month of `dayNumber`. */
export const startOfMonthOffset = (dayNumber: DayNumber, months: number): DayNumber => {
  const { year, month } = calendarDateFromDayNumber(dayNumber);
  return dayNumberFromParts(year, month - 1 + months, 1);
};

/** Signed number of calendar days from `start` to `end` (`end - start`). */
export const calendarDaysBetween = (start: CalendarDateInput, end: CalendarDateInput): number =>
  toDayNumber(end) - toDayNumber(start);

/** Day of the week, 0 = Sunday .. 6 = Saturday. */
export const weekdayOfDayNumber = (dayNumber: DayNumber): number => {
  // 1970-01-01 was a Thursday.
  const weekday = (dayNumber + 4) % 7;
  return weekday < 0 ? weekday + 7 : weekday;
};
