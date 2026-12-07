// The dated lines of a recurring order (P7 C21), pure: the recurrence box in, period dates and amounts out.
// Every period start is computed from the term's first start, never from the previous period, so a 31st stays
// the 31st in every month that has one. Money is Dec, never JS numbers.
import type { RecurrenceCalendar, RecurrenceFrequency, RecurrenceInput } from '@bos/contracts';
import { addDaysToDay, addMonthsToDay, bsLongOfDay } from '@bos/locale';
import { Dec } from '@bos/money-rules';

/** Months per period. */
export const PERIOD_MONTHS: Record<RecurrenceFrequency, number> = {
  monthly: 1,
  quarterly: 3,
  half_yearly: 6,
  yearly: 12,
};

/** `Period 3 (01 Asar 2083 BS to 31 Asar 2083 BS)` for bs; `Period 3 (2026-06-15 to 2026-07-14)` for ad. */
export function periodLabel(
  n: number,
  periodStart: string,
  periodEnd: string,
  calendar: RecurrenceCalendar,
): string {
  const show = (day: string): string => (calendar === 'bs' ? (bsLongOfDay(day) ?? day) : day);
  return `Period ${n} (${show(periodStart)} to ${show(periodEnd)})`;
}

/** One generated period; `amount` is the PRE-VAT period amount (the schedule line amount comes from the split). */
export interface GeneratedPeriod {
  seq: number;
  label: string;
  periodStart: string;
  periodEnd: string;
  plannedDate: string;
  amount: string;
}

export function generatePeriodLines(input: RecurrenceInput): GeneratedPeriod[] {
  const step = PERIOD_MONTHS[input.frequency];
  const periods: GeneratedPeriod[] = [];
  for (let i = 0; i < input.termPeriods; i += 1) {
    const periodStart = addMonthsToDay(input.firstPeriodStart, i * step, input.calendar);
    const nextStart = addMonthsToDay(input.firstPeriodStart, (i + 1) * step, input.calendar);
    const periodEnd = addDaysToDay(nextStart, -1);
    periods.push({
      seq: i + 1,
      label: periodLabel(i + 1, periodStart, periodEnd, input.calendar),
      periodStart,
      periodEnd,
      plannedDate: input.billTiming === 'advance' ? periodStart : nextStart,
      amount: input.periodAmount,
    });
  }
  return periods;
}

/** The first period share, rounded down so the last period can take the remainder. */
export function recurringPeriodShare(total: string, count: number): Dec {
  return new Dec(total).div(count).toDecimalPlaces(2, Dec.ROUND_DOWN);
}

/** `total` split into `count` VAT-inclusive amounts: each is total/count rounded down to the paisa, the last takes the rest. */
export function splitLastTakesRest(total: string, count: number): string[] {
  const share = recurringPeriodShare(total, count);
  if (share.isZero()) throw new Error('amount too small to split');
  const last = new Dec(total).minus(share.times(count - 1));
  return [...Array.from({ length: count - 1 }, () => share.toFixed(2)), last.toFixed(2)];
}

interface TermShape {
  frequency: RecurrenceFrequency;
  calendar: RecurrenceCalendar;
  termPeriods: number;
  firstPeriodStart: string;
}

/** The first day of the term's last period. */
export function lastPeriodStartOf(r: TermShape): string {
  return addMonthsToDay(
    r.firstPeriodStart,
    (r.termPeriods - 1) * PERIOD_MONTHS[r.frequency],
    r.calendar,
  );
}

/** lastPeriodStartOf(r) minus renewalNoticeDays; null when renewalMode is 'none'. */
export function renewalDueOn(
  r: TermShape & { renewalMode: string; renewalNoticeDays: number },
): string | null {
  if (r.renewalMode === 'none') return null;
  return addDaysToDay(lastPeriodStartOf(r), -r.renewalNoticeDays);
}
