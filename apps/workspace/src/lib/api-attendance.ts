import 'server-only';

import type {
  AttendanceDayDetailDto,
  AttendanceDayDto,
  AttendanceExceptionDto,
  AttendanceExceptionKind,
  ListAttendanceDaysQuery,
  RecalculateAttendanceBody,
  RecalculateAttendanceResult,
} from '@bos/contracts';

import type { Session } from './session';

export type AttendanceDaysQuery = { from: string; to: string } & Partial<
  Omit<ListAttendanceDaysQuery, 'from' | 'to'>
>;

export const ATTENDANCE_REGISTER_MAX_PAGES = 10;

export function listAttendanceDays(
  _session: Session,
  _query: AttendanceDaysQuery,
): Promise<{ items: AttendanceDayDto[]; total: number }> {
  throw new Error('not implemented');
}

export function listAllAttendanceDays(
  _session: Session,
  _query: Omit<AttendanceDaysQuery, 'limit' | 'offset'>,
): Promise<{ items: AttendanceDayDto[]; total: number; truncated: boolean }> {
  throw new Error('not implemented');
}

export function getAttendanceDay(
  _session: Session,
  _employeeId: string,
  _date: string,
): Promise<AttendanceDayDetailDto> {
  throw new Error('not implemented');
}

export function listAttendanceExceptions(
  _session: Session,
  _query: { period: string; kind?: readonly AttendanceExceptionKind[] },
): Promise<AttendanceExceptionDto[]> {
  throw new Error('not implemented');
}

export function recalculateAttendance(
  _session: Session,
  _body: RecalculateAttendanceBody,
): Promise<RecalculateAttendanceResult> {
  throw new Error('not implemented');
}
