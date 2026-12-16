import type { AttendanceDayDetailDto, AttendanceDayDto, EmployeeRefDto } from '@bos/contracts';
import { BS_MONTH_NAMES_EN, bsMonthOfDay, bsMonthRange } from '@bos/locale';
import { describe, expect, it } from 'vitest';

import {
  FROM_TAB_HREF,
  badgeTone,
  dayHref,
  monthChoice,
  recentMonths,
  registerGrid,
  sourceEvents,
  timeOrDash,
  toMonthGridDays,
} from './attendance-views';

const E1: EmployeeRefDto = {
  id: '00000000-0000-4000-8000-000000000001',
  employeeNo: 'E-001',
  displayName: 'Anita Break',
  userId: '00000000-0000-4000-8000-000000000011',
};
const E2: EmployeeRefDto = {
  id: '00000000-0000-4000-8000-000000000002',
  employeeNo: 'E-002',
  displayName: 'Bikash Rai',
  userId: '00000000-0000-4000-8000-000000000012',
};

function day(
  employee: EmployeeRefDto,
  workDate: string,
  overrides: Partial<AttendanceDayDto> = {},
): AttendanceDayDto {
  return {
    id: employee.id,
    employeeId: employee.id,
    workDate,
    dayKind: 'workday',
    shiftId: null,
    firstIn: null,
    lastOut: null,
    workedMinutes: 0,
    lateMinutes: 0,
    earlyMinutes: 0,
    overtimeMinutes: 0,
    status: 'present',
    leaveRequestId: null,
    exceptionCodes: [],
    calcVersion: 1,
    computedAt: `${workDate}T00:00:00.000Z`,
    periodId: null,
    createdAt: `${workDate}T00:00:00.000Z`,
    updatedAt: `${workDate}T00:00:00.000Z`,
    employee,
    locked: false,
    ...overrides,
  };
}

describe('Attendance view helpers', () => {
  it('G1 builds month choices, month days, register cells and source events', () => {
    const today = '2026-12-07';
    const currentParts = bsMonthOfDay(today);
    const currentRange = bsMonthRange(currentParts.bsYear, currentParts.bsMonth);
    const previousYear = currentParts.bsMonth === 1 ? currentParts.bsYear - 1 : currentParts.bsYear;
    const previousMonth = currentParts.bsMonth === 1 ? 12 : currentParts.bsMonth - 1;
    const currentKey = `${currentParts.bsYear}-${String(currentParts.bsMonth).padStart(2, '0')}`;
    const previousKey = `${previousYear}-${String(previousMonth).padStart(2, '0')}`;
    const current = monthChoice(undefined, today);
    expect(current).toEqual({
      key: currentKey,
      bsYear: currentParts.bsYear,
      bsMonth: currentParts.bsMonth,
      ...currentRange,
      label: `${BS_MONTH_NAMES_EN[currentParts.bsMonth - 1]} ${currentParts.bsYear}`,
      prevKey: previousKey,
      nextKey: null,
    });
    expect(monthChoice('2099-01', today)).toEqual(current);
    expect(monthChoice('bad', today)).toEqual(current);
    const previous = monthChoice(previousKey, today);
    expect(previous.nextKey).toBe(current.key);
    const beforePrevious = monthChoice(previous.prevKey, today);
    expect(recentMonths(today, 3)).toEqual([
      { key: current.key, label: current.label },
      { key: previous.key, label: previous.label },
      { key: beforePrevious.key, label: beforePrevious.label },
    ]);
    expect(FROM_TAB_HREF).toEqual({
      mine: '/attendance',
      team: '/attendance/team',
      admin: '/attendance/admin',
    });

    const absent = day(E1, today, { status: 'absent' });
    expect(toMonthGridDays([absent], 'mine')).toEqual([
      {
        date: today,
        kind: 'workday',
        note: undefined,
        badges: [
          {
            key: 'status',
            label: 'Absent',
            tone: 'error',
            href: `/attendance/days/${E1.id}/${today}?from=mine`,
          },
        ],
      },
    ]);
    expect(dayHref(E1.id, today, 'admin')).toBe(`/attendance/days/${E1.id}/${today}?from=admin`);
    expect(timeOrDash(null)).toBe('—');
    expect(timeOrDash('2026-12-07T03:00:00.000Z')).toBe('08:45');
    expect(badgeTone('incomplete')).toBe('warning');

    const d1 = '2026-12-01';
    const d2 = '2026-12-02';
    const d3 = '2026-12-03';
    const e2d1 = day(E2, d1);
    const e1d1 = day(E1, d1);
    const e1d2 = day(E1, d2);
    const grid = registerGrid([e2d1, e1d1, e1d2], d1, d3);
    expect(grid).toEqual({
      employees: [E1, E2],
      dates: [d1, d2, d3],
      cells: new Map([
        [`${E2.id}|${d1}`, e2d1],
        [`${E1.id}|${d1}`, e1d1],
        [`${E1.id}|${d2}`, e1d2],
      ]),
    });

    const correctionId = '00000000-0000-4000-8000-000000000021';
    const deviceId = '00000000-0000-4000-8000-000000000022';
    const leaveId = '00000000-0000-4000-8000-000000000023';
    const detail: AttendanceDayDetailDto = {
      ...day(E1, today),
      sources: [
        {
          kind: 'device_punch',
          id: deviceId,
          at: '2026-12-07T03:15:00.000Z',
          direction: 'in',
          label: 'Device punch',
        },
        {
          kind: 'correction',
          id: correctionId,
          at: '2026-12-07T12:15:00.000Z',
          direction: null,
          label: 'Correction applied',
        },
        { kind: 'leave', id: leaveId, at: null, direction: null, label: 'Leave approved' },
      ],
      checkins: [],
      corrections: [],
    };
    const events = sourceEvents(detail);
    expect(events.map((event) => event.key)).toEqual([
      `correction-${correctionId}`,
      `device_punch-${deviceId}`,
      `leave-${leaveId}`,
    ]);
    expect(events[0]).toMatchObject({
      at: '2026-12-07T12:15:00.000Z',
      actor: E1.displayName,
      title: 'Correction applied',
      href: `/attendance/corrections/${correctionId}`,
    });
    expect(events[1]).toMatchObject({
      at: '2026-12-07T03:15:00.000Z',
      actor: E1.displayName,
      title: 'Device punch',
      detail: 'In',
    });
    expect(events[2]).toMatchObject({
      at: `${today}T00:00:00+05:45`,
      actor: null,
      title: 'Leave approved',
      href: `/leave/requests/${leaveId}`,
    });
  });
});
