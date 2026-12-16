import type {
  AttendanceDayDetailDto,
  AttendanceDayDto,
  AttendanceDayStatus,
  EmployeeRefDto,
} from '@bos/contracts';
import { BS_MONTH_NAMES_EN, bsMonthOfDay, bsMonthRange } from '@bos/locale';
import type { MonthGridDay } from '@/components/ui/month-grid';
import type { TimelineEvent } from '@/components/ui/event-timeline';

import {
  ATTENDANCE_DAY_STATUS_LABELS,
  ATTENDANCE_DAY_STATUS_TONES,
} from '../labels/attendance-days';
import { kathmanduTimeText } from './correction-times';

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

function keyOf(bsYear: number, bsMonth: number): string {
  return `${bsYear}-${String(bsMonth).padStart(2, '0')}`;
}

function previousMonth(bsYear: number, bsMonth: number): { bsYear: number; bsMonth: number } {
  return bsMonth === 1 ? { bsYear: bsYear - 1, bsMonth: 12 } : { bsYear, bsMonth: bsMonth - 1 };
}

function nextMonth(bsYear: number, bsMonth: number): { bsYear: number; bsMonth: number } {
  return bsMonth === 12 ? { bsYear: bsYear + 1, bsMonth: 1 } : { bsYear, bsMonth: bsMonth + 1 };
}

/** `value` when it is a valid BS month key whose month has started; else the BS month of `today`. */
export function monthChoice(value: string | undefined, today: string): MonthChoice {
  const current = bsMonthOfDay(today);
  let bsYear = current.bsYear;
  let bsMonth = current.bsMonth;

  if (value && /^\d{4}-(0[1-9]|1[0-2])$/.test(value)) {
    const candidateYear = Number(value.slice(0, 4));
    const candidateMonth = Number(value.slice(5, 7));
    try {
      const candidate = bsMonthRange(candidateYear, candidateMonth);
      if (candidate.start <= today) {
        bsYear = candidateYear;
        bsMonth = candidateMonth;
      }
    } catch {
      // An unknown BS year falls back to the current month.
    }
  }

  const { start, end } = bsMonthRange(bsYear, bsMonth);
  const previous = previousMonth(bsYear, bsMonth);
  const next = nextMonth(bsYear, bsMonth);
  let nextKey: string | null = null;
  try {
    if (bsMonthRange(next.bsYear, next.bsMonth).start <= today) {
      nextKey = keyOf(next.bsYear, next.bsMonth);
    }
  } catch {
    // The calendar has no data for the following month.
  }

  return {
    key: keyOf(bsYear, bsMonth),
    bsYear,
    bsMonth,
    start,
    end,
    label: `${BS_MONTH_NAMES_EN[bsMonth - 1]} ${bsYear}`,
    prevKey: keyOf(previous.bsYear, previous.bsMonth),
    nextKey,
  };
}

/** The month of `today` and the `count - 1` months before it, newest first. */
export function recentMonths(
  today: string,
  count: number,
): readonly { key: string; label: string }[] {
  const months: { key: string; label: string }[] = [];
  let current = monthChoice(undefined, today);
  for (let i = 0; i < Math.max(0, Math.floor(count)); i++) {
    months.push({ key: current.key, label: current.label });
    if (i < count - 1) current = monthChoice(current.prevKey, today);
  }
  return months;
}

export function dayHref(employeeId: string, workDate: string, from: AttendanceDayFrom): string {
  return `/attendance/days/${employeeId}/${workDate}?from=${from}`;
}

/** 'HH:mm' in Kathmandu time, or '—' for null. */
export function timeOrDash(iso: string | null): string {
  return iso === null ? '—' : kathmanduTimeText(iso);
}

export function badgeTone(
  status: AttendanceDayStatus,
): 'neutral' | 'info' | 'success' | 'warning' | 'error' {
  switch (status) {
    case 'present':
      return 'success';
    case 'half_day':
    case 'incomplete':
      return 'warning';
    case 'absent':
      return 'error';
    case 'on_leave':
      return 'info';
    case 'holiday':
    case 'weekend':
      return 'neutral';
  }
}

export function toMonthGridDays(
  days: readonly AttendanceDayDto[],
  from: AttendanceDayFrom,
): MonthGridDay[] {
  return days.map((day) => ({
    date: day.workDate,
    kind: day.dayKind,
    ...(day.firstIn || day.lastOut
      ? { note: `${timeOrDash(day.firstIn)}–${timeOrDash(day.lastOut)}` }
      : {}),
    badges: [
      {
        key: 'status',
        label: ATTENDANCE_DAY_STATUS_LABELS[day.status],
        tone: ATTENDANCE_DAY_STATUS_TONES[day.status],
        href: dayHref(day.employeeId, day.workDate, from),
      },
    ],
  }));
}

export interface RegisterGrid {
  employees: readonly EmployeeRefDto[];
  dates: readonly string[];
  cells: ReadonlyMap<string, AttendanceDayDto>;
}

/** Employees sorted by employeeNo; one date per day from start to end; cells keyed `${employeeId}|${date}`. */
export function registerGrid(
  days: readonly AttendanceDayDto[],
  start: string,
  end: string,
): RegisterGrid {
  const dates: string[] = [];
  for (let date = start; date <= end;) {
    dates.push(date);
    const next = new Date(`${date}T00:00:00Z`);
    next.setUTCDate(next.getUTCDate() + 1);
    date = next.toISOString().slice(0, 10);
  }

  const employees = [...new Map(days.map((day) => [day.employee.id, day.employee])).values()].sort(
    (left, right) =>
      left.employeeNo.localeCompare(right.employeeNo) ||
      left.displayName.localeCompare(right.displayName),
  );
  const cells = new Map(days.map((day) => [`${day.employeeId}|${day.workDate}`, day]));
  return { employees, dates, cells };
}

/** One event per source, newest first (EventTimeline's order). */
export function sourceEvents(detail: AttendanceDayDetailDto): TimelineEvent[] {
  return detail.sources
    .map((source) => ({
      key: `${source.kind}-${source.id}`,
      at: source.at ?? `${detail.workDate}T00:00:00+05:45`,
      actor: source.kind === 'leave' ? null : detail.employee.displayName,
      title: source.label,
      ...(source.direction === 'in' || source.direction === 'out'
        ? { detail: source.direction === 'in' ? 'In' : 'Out' }
        : {}),
      ...(source.kind === 'correction'
        ? { href: `/attendance/corrections/${source.id}` }
        : source.kind === 'leave'
          ? { href: `/leave/requests/${source.id}` }
          : {}),
    }))
    .sort((left, right) => Date.parse(right.at) - Date.parse(left.at));
}
