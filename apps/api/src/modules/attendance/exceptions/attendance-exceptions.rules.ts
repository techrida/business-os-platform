import type { AttendanceExceptionKind } from '@bos/contracts';

export type DayExceptionKind =
  | 'missing_checkout'
  | 'late_beyond_grace'
  | 'absent_without_leave'
  | 'photo_missing';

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

export function periodWindow(_key: string): PeriodWindow {
  throw new Error('not implemented');
}

export function kathmanduHhmm(_at: Date): string {
  throw new Error('not implemented');
}

export function dayLink(_employeeId: string, _workDate: string): string {
  throw new Error('not implemented');
}

export function dayExceptionDetail(
  _kind: DayExceptionKind,
  _row: { firstIn: Date | null; lateMinutes: number },
): string {
  throw new Error('not implemented');
}

export function unmappedDetail(_row: {
  deviceUserId: string;
  deviceName: string;
  punches: number;
}): string {
  throw new Error('not implemented');
}

export function afterLockDetail(_punches: number): string {
  throw new Error('not implemented');
}

export function kindsAsked(
  _kind: readonly AttendanceExceptionKind[] | undefined,
): readonly AttendanceExceptionKind[] {
  throw new Error('not implemented');
}
