import type { AdjustmentInput } from './types.js';

/** The change in present days an approved earlier-period correction makes, as a 2-decimal string (may be negative or '0.00'). */
export function priorPeriodDayDelta(input: AdjustmentInput): string {
  const beforeHalves =
    input.before === 'present'
      ? 2
      : input.before === 'half_day'
        ? 1
        : input.before === 'absent' || input.before === 'incomplete'
          ? 0
          : null;
  if (beforeHalves === null) return '0.00';
  let afterHalves: number;
  if (input.kind === 'remote_work' || input.kind === 'on_duty') {
    afterHalves = 2;
  } else if (input.requestedWorkedMinutes === null) {
    return '0.00';
  } else if (input.shift === null) {
    afterHalves = 2;
  } else if (input.requestedWorkedMinutes >= input.shift.fullDayMinutes) {
    afterHalves = 2;
  } else if (input.requestedWorkedMinutes >= input.shift.halfDayMinutes) {
    afterHalves = 1;
  } else {
    afterHalves = 0;
  }
  return ((afterHalves - beforeHalves) / 2).toFixed(2);
}
