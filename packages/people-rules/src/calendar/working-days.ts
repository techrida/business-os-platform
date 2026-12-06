// Classify AD days against weekend rules and holidays, and count working days in halves (P7 unit H09).
import type { DayPart, HolidayInput, SkippedDay, WeekendRule } from './types.js';

export type DayKind = 'workday' | 'half_day' | 'weekend' | 'holiday';

/** ISO weekday of an AD day: 1 = Monday ... 7 = Sunday. */
export function isoWeekdayOf(_date: string): number {
  throw new Error('not implemented');
}

/** The AD day after `date`. */
export function nextDay(_date: string): string {
  throw new Error('not implemented');
}

/** The holiday of `date` that applies to a person of `gender`, or null. */
export function holidayFor(_date: string, _holidays: readonly HolidayInput[], _gender: string | null): HolidayInput | null {
  throw new Error('not implemented');
}

export function classifyDay(_date: string, _rules: WeekendRule[], _holidays: HolidayInput[], _gender: string | null): DayKind {
  throw new Error('not implemented');
}

export function countWorkingDays(_input: {
  from: string;
  to: string;
  fromPart: DayPart;
  toPart: DayPart;
  rules: WeekendRule[];
  holidays: HolidayInput[];
  gender: string | null;
  countNonWorkingDays: boolean;
}): { days: string; skipped: SkippedDay[] } {
  throw new Error('not implemented');
}
