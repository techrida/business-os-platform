// Classify AD days against weekend rules and holidays, and count working days in halves (P7 unit H09).
import type { DayPart, HolidayInput, SkippedDay, WeekendRule } from './types.js';

export type DayKind = 'workday' | 'half_day' | 'weekend' | 'holiday';

const NO_RULE = { weekendDays: [] as number[], halfDays: [] as number[] };

/** ISO weekday of an AD day: 1 = Monday ... 7 = Sunday. */
export function isoWeekdayOf(date: string): number {
  const d = new Date(`${date}T00:00:00Z`).getUTCDay();
  return d === 0 ? 7 : d;
}

/** The AD day after `date`. */
export function nextDay(date: string): string {
  const t = new Date(`${date}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() + 1);
  return t.toISOString().slice(0, 10);
}

/** The holiday of `date` that applies to a person of `gender`, or null. */
export function holidayFor(
  date: string,
  holidays: readonly HolidayInput[],
  gender: string | null,
): HolidayInput | null {
  return (
    holidays.find((h) => h.date === date && (h.audience === 'all' || h.audience === gender)) ?? null
  );
}

export function classifyDay(
  date: string,
  rules: WeekendRule[],
  holidays: HolidayInput[],
  gender: string | null,
): DayKind {
  const rule =
    rules.find(
      (r) => r.effectiveFrom <= date && (r.effectiveTo === null || r.effectiveTo >= date),
    ) ?? NO_RULE;
  const h = holidayFor(date, holidays, gender);
  if (h && !h.halfDay) return 'holiday';
  const wd = isoWeekdayOf(date);
  if (rule.weekendDays.includes(wd)) return 'weekend';
  if (h || rule.halfDays.includes(wd)) return 'half_day';
  return 'workday';
}

const HALVES: Record<DayKind, number> = { workday: 2, half_day: 1, weekend: 0, holiday: 0 };

export function countWorkingDays(input: {
  from: string;
  to: string;
  fromPart: DayPart;
  toPart: DayPart;
  rules: WeekendRule[];
  holidays: HolidayInput[];
  gender: string | null;
  countNonWorkingDays: boolean;
}): { days: string; skipped: SkippedDay[] } {
  const { from, to, rules, holidays, gender, countNonWorkingDays } = input;
  if (from > to) throw new RangeError('from is after to');
  // Halves are integers, so no float is ever summed.
  let halves = 0;
  const skipped: SkippedDay[] = [];
  for (let d = from; d <= to; d = nextDay(d)) {
    const kind = classifyDay(d, rules, holidays, gender);
    let value = countNonWorkingDays ? 2 : HALVES[kind];
    const part =
      from === to
        ? input.fromPart !== 'full'
          ? input.fromPart
          : input.toPart
        : d === from
          ? input.fromPart
          : d === to
            ? input.toPart
            : 'full';
    if (part !== 'full') value = Math.min(value, 1);
    halves += value;
    if (!countNonWorkingDays && kind !== 'workday') {
      skipped.push({
        date: d,
        kind,
        name: kind === 'weekend' ? null : (holidayFor(d, holidays, gender)?.name ?? null),
      });
    }
  }
  return { days: (halves / 2).toFixed(2), skipped };
}
