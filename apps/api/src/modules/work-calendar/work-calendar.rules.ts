// Pure rules of the work calendar routes (P7 unit H09): the default weekend, AD and BS day conversions, range checks
// and weekend-day normalising. Every RangeError of the BS converter becomes a 400 here, never a 500.
import { CALENDAR_MAX_RANGE_DAYS } from '@bos/contracts';
import { bsMonthOfDay, bsMonthRange, formatBs } from '@bos/locale';
import type { WeekendRule } from '@bos/people-rules';
import { BadRequestException } from '@nestjs/common';

/** The weekend of an entity that has no calendar row yet: Saturday, not confirmed (tables.md 10e). */
export const DEFAULT_WEEKEND_RULE: WeekendRule = {
  effectiveFrom: '2000-01-01',
  effectiveTo: null,
  weekendDays: [6],
  halfDays: [],
};
export const DEFAULT_CALENDAR_NAME = 'Company calendar';

const DAY_MS = 86_400_000;

const badRequest = (message: string) => new BadRequestException({ code: 'bad_request', message });

function inBsRange<T>(convert: () => T): T {
  try {
    return convert();
  } catch (error) {
    if (error instanceof RangeError)
      throw badRequest('Dates must fall between BS 2000 and BS 2090');
    throw error;
  }
}

/** Midnight in Kathmandu of an AD day (vendor-bill.rules.ts:270-272). */
export function instantOf(date: string): Date {
  return new Date(`${date}T00:00:00+05:45`);
}

/** The BS date of an AD day as YYYY-MM-DD; 400 when outside the converter's range. */
export function bsLabelOf(date: string): string {
  return inBsRange(() => formatBs(instantOf(date), 'YYYY-MM-DD'));
}

/** The BS year an AD day falls in; 400 when outside the range. */
export function bsYearOf(date: string): number {
  return inBsRange(() => bsMonthOfDay(date).bsYear);
}

/** First and last AD day of a BS year. */
export function bsYearBounds(bsYear: number): { start: string; end: string } {
  return inBsRange(() => ({
    start: bsMonthRange(bsYear, 1).start,
    end: bsMonthRange(bsYear, 12).end,
  }));
}

/** Number of days from `from` to `to`, both counted. */
export function daysInRange(from: string, to: string): number {
  return (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS + 1;
}

/** 400 unless from <= to, both days convert to BS, and the range holds at most CALENDAR_MAX_RANGE_DAYS days. */
export function assertRange(from: string, to: string): void {
  if (from > to) throw badRequest('The start date must be on or before the end date');
  // A day past 9999-12-31 has no YYYY-MM-DD form, so the day loop would never reach `to`; stay inside BS 2000-2090.
  bsYearOf(from);
  bsYearOf(to);
  if (daysInRange(from, to) > CALENDAR_MAX_RANGE_DAYS)
    throw badRequest('Choose a range of 400 days or fewer');
}

/** Sorted, without duplicates; 400 when a day is both a weekend day and a half day. */
export function normalizeWeekendDays(body: { weekendDays: number[]; halfDays: number[] }): {
  weekendDays: number[];
  halfDays: number[];
} {
  const clean = (days: number[]) => [...new Set(days)].sort((x, y) => x - y);
  const weekendDays = clean(body.weekendDays);
  const halfDays = clean(body.halfDays);
  if (weekendDays.some((day) => halfDays.includes(day))) {
    throw badRequest('A day cannot be both a weekend day and a half day');
  }
  return { weekendDays, halfDays };
}

/** The AD day before `date`. */
export function previousDay(date: string): string {
  const t = new Date(`${date}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() - 1);
  return t.toISOString().slice(0, 10);
}
