import type { DayCalcInput, DayCalcResult, ShiftInput } from './types.js';
import { nextDay } from '../calendar/working-days.js';

export const ATTENDANCE_CALC_VERSION = 1;
/** Minutes after a night shift's end during which punches still count for that night. */
export const PUNCH_AFTER_SHIFT_MINUTES = 120;
/** The exception codes in the order the result lists them (same values as ATTENDANCE_DAY_EXCEPTION_CODES). */
export const DAY_EXCEPTION_ORDER = [
  'missing_checkout',
  'late_beyond_grace',
  'absent_without_leave',
  'photo_missing',
  'no_shift',
  'calendar_unpublished',
] as const;

/** Kathmandu wall time on an AD day, as an instant. */
export function kathmanduInstant(day: string, wallTime: string): string {
  return new Date(`${day}T${wallTime.slice(0, 5)}:00+05:45`).toISOString();
}

/** The punches of [from, to) count for `workDate`. */
export function punchWindow(
  workDate: string,
  shift: ShiftInput | null,
  previousShift: ShiftInput | null,
): { from: string; to: string } {
  const dayStart = kathmanduInstant(workDate, '00:00');
  const nextStart = kathmanduInstant(nextDay(workDate), '00:00');
  let from = dayStart;
  if (previousShift?.crossesMidnight) {
    const prevEnd =
      Date.parse(kathmanduInstant(workDate, previousShift.endTime)) +
      PUNCH_AFTER_SHIFT_MINUTES * 60_000;
    from = new Date(Math.max(Date.parse(dayStart), prevEnd)).toISOString();
  }
  let to = nextStart;
  if (shift?.crossesMidnight) {
    to = new Date(
      Date.parse(kathmanduInstant(nextDay(workDate), shift.endTime)) +
        PUNCH_AFTER_SHIFT_MINUTES * 60_000,
    ).toISOString();
  }
  return { from, to };
}

/** The expected start and end of the shift on `workDate`, as instants. */
export function shiftBounds(workDate: string, shift: ShiftInput): { start: string; end: string } {
  return {
    start: kathmanduInstant(workDate, shift.startTime),
    end: kathmanduInstant(shift.crossesMidnight ? nextDay(workDate) : workDate, shift.endTime),
  };
}

/** Whole minutes from `a` to `b` (0 when b is before a). */
export function minutesBetween(a: string, b: string): number {
  return Math.max(0, Math.floor((Date.parse(b) - Date.parse(a)) / 60_000));
}

export function calculateDay(input: DayCalcInput): DayCalcResult {
  const kind = input.dayKind === 'half_day' ? 'workday' : input.dayKind;
  const codes = new Set<string>();
  if (!input.calendarPublished) codes.add('calendar_unpublished');
  if (input.photoMissing) codes.add('photo_missing');

  const corrections = input.punches.filter((punch) => punch.source === 'correction');
  const others = input.punches
    .filter((punch) => punch.source !== 'correction')
    .toSorted((a, b) => a.at.localeCompare(b.at));
  const corrIn =
    corrections
      .filter((punch) => punch.direction === 'in')
      .map((punch) => punch.at)
      .sort()[0] ?? null;
  const corrOuts = corrections
    .filter((punch) => punch.direction === 'out')
    .map((punch) => punch.at)
    .sort();
  const corrOut = corrOuts.at(-1) ?? null;
  const firstIn = corrIn ?? others.find((punch) => punch.direction !== 'out')?.at ?? null;
  const outCandidate =
    corrOut ?? others.toReversed().find((punch) => punch.direction !== 'in')?.at ?? null;
  const lastOut =
    outCandidate !== null && firstIn !== null && outCandidate > firstIn ? outCandidate : null;
  const span = firstIn !== null && lastOut !== null ? minutesBetween(firstIn, lastOut) : 0;
  const breakMin = input.shift?.breakMinutes ?? 0;
  const worked = span > breakMin ? span - breakMin : span;
  const overtimeOf = (minutes: number) =>
    input.shift !== null &&
    input.shift.overtimeAfterMinutes !== null &&
    minutes > input.shift.overtimeAfterMinutes
      ? minutes - input.shift.overtimeAfterMinutes
      : 0;
  const stillOpen =
    input.shift !== null
      ? input.now <
        new Date(
          Date.parse(shiftBounds(input.workDate, input.shift).end) +
            PUNCH_AFTER_SHIFT_MINUTES * 60_000,
        ).toISOString()
      : input.now < kathmanduInstant(nextDay(input.workDate), '00:00');

  let status: DayCalcResult['status'];
  let late = 0;
  let early = 0;
  let overtime = 0;
  if (kind === 'weekend' || kind === 'holiday') {
    status = kind;
    overtime = input.shift !== null && input.shift.overtimeAfterMinutes !== null ? worked : 0;
    if (firstIn !== null && lastOut === null && !stillOpen) codes.add('missing_checkout');
  } else if (input.leave?.part === 'full') {
    status = 'on_leave';
  } else if (firstIn !== null && lastOut === null) {
    status = 'incomplete';
    if (!stillOpen) codes.add('missing_checkout');
    if (input.shift === null) codes.add('no_shift');
  } else if (input.shift === null) {
    codes.add('no_shift');
    if (firstIn === null) {
      status = 'absent';
      if (input.leave === null) codes.add('absent_without_leave');
    } else {
      status = 'present';
    }
  } else {
    const half = input.leave !== null || input.dayKind === 'half_day';
    const required = half ? input.shift.halfDayMinutes : input.shift.fullDayMinutes;
    if (firstIn === null) {
      status = 'absent';
      codes.add('absent_without_leave');
    } else {
      const { start, end } = shiftBounds(input.workDate, input.shift);
      if (!half) {
        const rawLate = minutesBetween(start, firstIn);
        late = rawLate > input.shift.graceInMinutes ? rawLate : 0;
        const rawEarly = minutesBetween(lastOut ?? firstIn, end);
        early = rawEarly > input.shift.graceOutMinutes ? rawEarly : 0;
      }
      if (late > 0) codes.add('late_beyond_grace');
      if (worked >= required) status = input.leave !== null ? 'half_day' : 'present';
      else if (!half && worked >= input.shift.halfDayMinutes) status = 'half_day';
      else {
        status = 'absent';
        codes.add('absent_without_leave');
      }
      overtime = overtimeOf(worked);
    }
  }

  return {
    dayKind: kind,
    status,
    firstIn,
    lastOut,
    workedMinutes: worked,
    lateMinutes: late,
    earlyMinutes: early,
    overtimeMinutes: overtime,
    exceptionCodes: DAY_EXCEPTION_ORDER.filter((code) => codes.has(code)),
  };
}
