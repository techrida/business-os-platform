// Pure rules of the work calendar routes (P7 unit H09): the default weekend, AD and BS day conversions, range checks
// and weekend-day normalising. Every RangeError of the BS converter becomes a 400 here, never a 500.
import type { WeekendRule } from '@bos/people-rules';
import { BadRequestException } from '@nestjs/common';

/** The weekend of an entity that has no calendar row yet: Saturday, not confirmed (tables.md 10e). */
export const DEFAULT_WEEKEND_RULE: WeekendRule = { effectiveFrom: '2000-01-01', effectiveTo: null, weekendDays: [6], halfDays: [] };
export const DEFAULT_CALENDAR_NAME = 'Company calendar';

/** Midnight in Kathmandu of an AD day (vendor-bill.rules.ts:270-272). */
export function instantOf(_date: string): Date {
  throw new Error('not implemented');
}

/** The BS date of an AD day as YYYY-MM-DD; 400 when outside the converter's range. */
export function bsLabelOf(_date: string): string {
  throw new Error('not implemented');
}

/** The BS year an AD day falls in; 400 when outside the range. */
export function bsYearOf(_date: string): number {
  throw new Error('not implemented');
}

/** First and last AD day of a BS year. */
export function bsYearBounds(_bsYear: number): { start: string; end: string } {
  throw new Error('not implemented');
}

/** Number of days from `from` to `to`, both counted. */
export function daysInRange(_from: string, _to: string): number {
  throw new Error('not implemented');
}

/** 400 unless from <= to and the range holds at most CALENDAR_MAX_RANGE_DAYS days. */
export function assertRange(_from: string, _to: string): void {
  throw new Error('not implemented');
}

/** Sorted, without duplicates; 400 when a day is both a weekend day and a half day. */
export function normalizeWeekendDays(_body: { weekendDays: number[]; halfDays: number[] }): {
  weekendDays: number[];
  halfDays: number[];
} {
  throw new Error('not implemented');
}

/** The AD day before `date`. */
export function previousDay(_date: string): string {
  throw new Error('not implemented');
}
