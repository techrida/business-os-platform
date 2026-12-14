import type { DayCalcInput, DayCalcResult, ShiftInput } from './types.js';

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
  throw new Error('not implemented');
}

/** The next AD day. */
export function nextDay(day: string): string {
  throw new Error('not implemented');
}

/** The punches of [from, to) count for `workDate`. */
export function punchWindow(
  workDate: string,
  shift: ShiftInput | null,
  previousShift: ShiftInput | null,
): { from: string; to: string } {
  throw new Error('not implemented');
}

/** The expected start and end of the shift on `workDate`, as instants. */
export function shiftBounds(workDate: string, shift: ShiftInput): { start: string; end: string } {
  throw new Error('not implemented');
}

/** Whole minutes from `a` to `b` (0 when b is before a). */
export function minutesBetween(a: string, b: string): number {
  throw new Error('not implemented');
}

export function calculateDay(input: DayCalcInput): DayCalcResult {
  throw new Error('not implemented');
}
