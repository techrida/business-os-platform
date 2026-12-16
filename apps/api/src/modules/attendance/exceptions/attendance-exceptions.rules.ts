import { ATTENDANCE_EXCEPTION_KINDS, type AttendanceExceptionKind } from '@bos/contracts';
import { bsMonthRange } from '@bos/locale';

import { badRequest } from '../days/attendance-days.rules';

export type DayExceptionKind =
  'missing_checkout' | 'late_beyond_grace' | 'absent_without_leave' | 'photo_missing';

export const DAY_EXCEPTION_KINDS: readonly DayExceptionKind[] = [
  'missing_checkout',
  'late_beyond_grace',
  'absent_without_leave',
  'photo_missing',
];

/** Rows per kind section. Beyond this the section is cut (section 15 choice 6). */
export const ATTENDANCE_EXCEPTIONS_MAX_ROWS = 2000;
export const UNMAPPED_LINK = '/settings/people/attendance';

export interface PeriodWindow {
  bsYear: number;
  bsMonth: number;
  start: string;
  end: string;
}

export function periodWindow(key: string): PeriodWindow {
  const bsYear = Number(key.slice(0, 4));
  const bsMonth = Number(key.slice(5, 7));
  try {
    const { start, end } = bsMonthRange(bsYear, bsMonth);
    return { bsYear, bsMonth, start, end };
  } catch {
    throw badRequest('This BS month is outside the calendar.');
  }
}

export function kathmanduHhmm(at: Date): string {
  return new Date(at.getTime() + 345 * 60_000).toISOString().slice(11, 16);
}

export function dayLink(employeeId: string, workDate: string): string {
  return `/attendance/days/${employeeId}/${workDate}`;
}

export function dayExceptionDetail(
  kind: DayExceptionKind,
  row: { firstIn: Date | null; lateMinutes: number },
): string {
  switch (kind) {
    case 'missing_checkout':
      return row.firstIn === null
        ? 'No check-out.'
        : `Checked in at ${kathmanduHhmm(row.firstIn)}; no check-out.`;
    case 'late_beyond_grace':
      return `Late by ${row.lateMinutes} min.`;
    case 'absent_without_leave':
      return 'Absent on a working day with no leave.';
    case 'photo_missing':
      return 'A web check-in has no photo.';
  }
}

export function unmappedDetail(row: {
  deviceUserId: string;
  deviceName: string;
  punches: number;
}): string {
  return `Device user ${row.deviceUserId} on ${row.deviceName}: ${row.punches} ${row.punches === 1 ? 'punch' : 'punches'} with no employee.`;
}

export function afterLockDetail(punches: number): string {
  return `${punches} ${punches === 1 ? 'punch' : 'punches'} arrived after the period was locked.`;
}

export function kindsAsked(
  kind: readonly AttendanceExceptionKind[] | undefined,
): readonly AttendanceExceptionKind[] {
  if (!kind || kind.length === 0) return ATTENDANCE_EXCEPTION_KINDS;
  return ATTENDANCE_EXCEPTION_KINDS.filter((candidate) => kind.includes(candidate));
}
