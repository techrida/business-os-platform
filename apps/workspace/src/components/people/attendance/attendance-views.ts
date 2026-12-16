import type {
  AttendanceDayDetailDto,
  AttendanceDayDto,
  AttendanceDayStatus,
  EmployeeRefDto,
} from '@bos/contracts';
import type { MonthGridDay } from '@/components/ui/month-grid';
import type { TimelineEvent } from '@/components/ui/event-timeline';

export type AttendanceDayFrom = 'mine' | 'team' | 'admin';
export const FROM_TAB_HREF: Readonly<Record<AttendanceDayFrom, string>> = {
  mine: '/attendance',
  team: '/attendance/team',
  admin: '/attendance/admin',
};

export interface MonthChoice {
  key: string;
  bsYear: number;
  bsMonth: number;
  start: string;
  end: string;
  label: string;
  prevKey: string;
  nextKey: string | null;
}

export function monthChoice(_value: string | undefined, _today: string): MonthChoice {
  throw new Error('not implemented');
}

export function recentMonths(
  _today: string,
  _count: number,
): readonly { key: string; label: string }[] {
  throw new Error('not implemented');
}

export function dayHref(_employeeId: string, _workDate: string, _from: AttendanceDayFrom): string {
  throw new Error('not implemented');
}

export function timeOrDash(_iso: string | null): string {
  throw new Error('not implemented');
}

export function badgeTone(
  _status: AttendanceDayStatus,
): 'neutral' | 'info' | 'success' | 'warning' | 'error' {
  throw new Error('not implemented');
}

export function toMonthGridDays(
  _days: readonly AttendanceDayDto[],
  _from: AttendanceDayFrom,
): MonthGridDay[] {
  throw new Error('not implemented');
}

export interface RegisterGrid {
  employees: readonly EmployeeRefDto[];
  dates: readonly string[];
  cells: ReadonlyMap<string, AttendanceDayDto>;
}

export function registerGrid(
  _days: readonly AttendanceDayDto[],
  _start: string,
  _end: string,
): RegisterGrid {
  throw new Error('not implemented');
}

export function sourceEvents(_detail: AttendanceDayDetailDto): TimelineEvent[] {
  throw new Error('not implemented');
}
