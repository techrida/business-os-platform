import type { ShiftStatus } from '@bos/contracts';

export const SHIFT_STATUS_LABELS: Readonly<Record<ShiftStatus, string>> = {
  active: 'Active',
  retired: 'Retired',
};

/** ISO weekday to its name. */
export const WEEKDAY_LABELS: Readonly<Record<number, string>> = {
  1: 'Monday',
  2: 'Tuesday',
  3: 'Wednesday',
  4: 'Thursday',
  5: 'Friday',
  6: 'Saturday',
  7: 'Sunday',
};

/** Display order: Sunday first, as the work week starts on Sunday. */
export const WEEKDAY_ORDER: readonly number[] = [7, 1, 2, 3, 4, 5, 6];

export const NAME_TAKEN = 'An active shift already has this name.';
export const OVERLAP = 'This person already has a shift on one of these days in these dates.';

/** 'Sun, Mon, Tue' in WEEKDAY_ORDER. */
export function weekdayList(weekdays: readonly number[]): string {
  return WEEKDAY_ORDER.filter((d) => weekdays.includes(d))
    .map((d) => (WEEKDAY_LABELS[d] ?? '').slice(0, 3))
    .join(', ');
}

/** 480 -> '8 h'; 450 -> '7 h 30 min'; 30 -> '30 min'; 0 -> '0 min'. */
export function formatMinutes(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const r = minutes % 60;
  if (h === 0) return `${r} min`;
  if (r === 0) return `${h} h`;
  return `${h} h ${r} min`;
}
