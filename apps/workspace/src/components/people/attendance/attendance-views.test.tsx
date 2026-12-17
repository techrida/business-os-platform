// @vitest-environment jsdom
import type {
  AccessScope,
  AttendanceDayDetailDto,
  AttendanceDayDto,
  AttendanceExceptionDto,
  Permission,
} from '@bos/contracts';
import { kathmanduDateString } from '@bos/locale';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { PeopleViewer } from '@/lib/people-hubs';
import type { Session } from '@/lib/session';
import { mountForm } from '@/test/form-interactions';

const mocks = vi.hoisted(() => ({
  listAttendanceDays: vi.fn(),
  grantScope: vi.fn(),
}));
vi.mock('@/lib/api-attendance', () => ({ listAttendanceDays: mocks.listAttendanceDays }));
vi.mock('@/lib/grants', () => ({ grantScope: mocks.grantScope }));

import { monthChoice, registerGrid } from './attendance-views';
import { MyAttendanceMonth } from './my-attendance-month';
import { TeamAttendanceTable } from './team-attendance-table';
import { AttendanceRegister } from './attendance-register';
import { DayDetail } from './day-detail';
import { ExceptionList } from './exception-list';
import { EmployeeAttendanceTab } from './employee-attendance-tab';

const E1 = '11111111-1111-4111-8111-111111111111';
const E2 = '22222222-2222-4222-8222-222222222222';
const D1 = '33333333-3333-4333-8333-333333333333';
const session = {} as Session;
const viewer: PeopleViewer = {
  grants: new Map<Permission, AccessScope>([['attendance.read', 'all']]),
  employeeId: null,
  directReportCount: 0,
};

function employee(id = E1, employeeNo = 'E-001', displayName = 'Asha Karki') {
  return { id, employeeNo, displayName, userId: null };
}

function dayDto(overrides: Partial<AttendanceDayDto> = {}): AttendanceDayDto {
  const rowEmployee = overrides.employee ?? employee();
  return {
    id: D1,
    employeeId: rowEmployee.id,
    workDate: '2026-12-07',
    dayKind: 'workday',
    shiftId: null,
    firstIn: '2026-12-07T03:20:00.000Z',
    lastOut: '2026-12-07T12:00:00.000Z',
    workedMinutes: 495,
    lateMinutes: 0,
    earlyMinutes: 0,
    overtimeMinutes: 0,
    status: 'present',
    leaveRequestId: null,
    exceptionCodes: [],
    calcVersion: 1,
    computedAt: '2026-12-07T12:00:00.000Z',
    periodId: null,
    createdAt: '2026-12-07T12:00:00.000Z',
    updatedAt: '2026-12-07T12:00:00.000Z',
    employee: rowEmployee,
    locked: false,
    ...overrides,
  };
}

function detailDto(overrides: Partial<AttendanceDayDetailDto> = {}): AttendanceDayDetailDto {
  const day = dayDto();
  return {
    ...day,
    sources: [
      {
        kind: 'device_punch',
        id: '55555555-5555-4555-8555-555555555555',
        at: '2026-12-07T03:00:00.000Z',
        direction: 'in',
        label: 'Device punch',
      },
      {
        kind: 'web_checkin',
        id: '66666666-6666-4666-8666-666666666666',
        at: '2026-12-07T03:20:00.000Z',
        direction: 'in',
        label: 'Web check-in',
      },
    ],
    checkins: [
      {
        id: '77777777-7777-4777-8777-777777777777',
        employeeId: E1,
        direction: 'in',
        serverTime: '2026-12-07T03:20:00.000Z',
        workDate: '2026-12-07',
        workMode: 'office',
        locationStatus: 'captured',
        photoStatus: 'not_collected',
        note: null,
      },
    ],
    rawPunches: [
      {
        id: '88888888-8888-4888-8888-888888888888',
        punchedAt: '2026-12-07T03:00:00.000Z',
        deviceName: 'Front door',
        punchType: 'in',
      },
    ],
    corrections: [
      {
        id: '99999999-9999-4999-8999-999999999999',
        number: 'ATC-2083-0001',
        status: 'approved',
      },
    ],
    ...overrides,
  };
}

describe('attendance view components', () => {
  describe('G2 my month shows one badge per day', () => {
    it('links status badges and supports an empty month without navigation', async () => {
      const month = monthChoice(undefined, '2026-12-07');
      const view = await mountForm(
        <MyAttendanceMonth
          days={[
            dayDto({ status: 'present' }),
            dayDto({
              id: '44444444-4444-4444-8444-444444444444',
              workDate: '2026-12-08',
              status: 'incomplete',
            }),
          ]}
          month={month}
          from="mine"
          basePath="/attendance"
          label="My attendance"
        />,
      );
      const links = [...view.container.querySelectorAll('a')];
      expect(links.map((link) => link.textContent?.trim())).toContain('Present');
      expect(links.map((link) => link.textContent?.trim())).toContain('Incomplete');
      expect(
        view.container.querySelector(`a[href="/attendance?month=${month.prevKey}"]`),
      ).not.toBeNull();
      expect(view.container.textContent).toContain('Previous month');
      await view.unmount();

      const empty = await mountForm(
        <MyAttendanceMonth
          days={[]}
          month={month}
          from="mine"
          basePath="/attendance"
          label="My attendance"
          noNav
        />,
      );
      expect(empty.container.textContent).toContain('No attendance recorded yet.');
      expect(empty.container.textContent).not.toContain('Previous month');
      await empty.unmount();
    });
  });

  describe('G3 the team table holds no location or photo', () => {
    it('shows only the attendance fields and the empty state', async () => {
      const day = dayDto({ lateMinutes: 5, earlyMinutes: 0 });
      const view = await mountForm(<TeamAttendanceTable days={[day]} date={day.workDate} />);
      const headers = [...view.container.querySelectorAll('th')].map((cell) =>
        cell.textContent?.trim(),
      );
      expect(headers).toEqual(['Employee', 'Status', 'In', 'Out', 'Late (min)', 'Early (min)']);
      expect(view.container.textContent).toContain('09:05');
      expect(view.container.textContent).toContain('17:45');
      expect(view.container.textContent).toContain('5');
      expect(view.container.textContent).toContain('0');
      expect(view.container.textContent).not.toMatch(/location|photo|latitude|longitude|check-in/i);
      await view.unmount();

      const empty = await mountForm(<TeamAttendanceTable days={[]} date={day.workDate} />);
      expect(empty.container.textContent).toContain('No attendance recorded yet');
      await empty.unmount();
    });
  });

  describe('G4 the register has a cell per employee and day', () => {
    it('shows linked status cells and an empty-day marker', async () => {
      const e1 = employee(E1, 'E-001', 'Asha Karki');
      const e2 = employee(E2, 'E-002', 'Bina Lama');
      const grid = registerGrid(
        [
          dayDto({ employee: e2, workDate: '2026-12-07', status: 'half_day' }),
          dayDto({ employee: e1, workDate: '2026-12-07', status: 'present' }),
          dayDto({ employee: e1, workDate: '2026-12-08', status: 'absent' }),
        ],
        '2026-12-07',
        '2026-12-09',
      );
      const view = await mountForm(<AttendanceRegister grid={grid} monthLabel="December 2083" />);
      const headers = [...view.container.querySelectorAll('th')].map((cell) =>
        cell.textContent?.trim(),
      );
      expect(headers).toEqual(['Employee', '1', '2', '3']);
      const present = view.container.querySelector<HTMLAnchorElement>(
        'a[aria-label="Asha Karki, 2026-12-07: Present"]',
      );
      expect(present?.textContent).toBe('P');
      const binaRow = [...view.container.querySelectorAll('tbody tr')].find((row) =>
        row.textContent?.includes('Bina Lama'),
      );
      expect(binaRow?.querySelectorAll('td')[2]?.textContent).toBe('—');
      expect(view.container.textContent).toContain('P Present');
      expect(view.container.textContent).toContain('HD Half day');
      await view.unmount();
    });
  });

  describe('G5 the day page shows punches, check-ins, raw punches and corrections', () => {
    it('renders the source details and only shows coordinates supplied by the API', async () => {
      const day = detailDto();
      const view = await mountForm(<DayDetail day={day} />);
      expect(
        view.container.querySelector('ol[aria-label="Punches of this day"]')?.children.length,
      ).toBe(2);
      const locationCell = [...view.container.querySelectorAll('td')].find((cell) =>
        cell.textContent?.startsWith('Location captured'),
      );
      expect(locationCell?.textContent).toBe('Location captured');
      expect(view.container.textContent).toContain('Front door');
      expect(
        view.container.querySelector(
          'a[href="/attendance/corrections/99999999-9999-4999-8999-999999999999"]',
        )?.textContent,
      ).toBe('ATC-2083-0001 (approved)');
      expect(view.container.querySelectorAll('img')).toHaveLength(0);
      await view.unmount();

      const withCoordinates = detailDto();
      delete withCoordinates.rawPunches;
      withCoordinates.checkins = withCoordinates.checkins.map((checkin) => ({
        ...checkin,
        latitude: 27.7,
        longitude: 85.3,
      }));
      const second = await mountForm(<DayDetail day={withCoordinates} />);
      const coordinateCell = [...second.container.querySelectorAll('td')].find((cell) =>
        cell.textContent?.startsWith('Location captured'),
      );
      expect(coordinateCell?.textContent).toBe('Location captured (27.70000, 85.30000)');
      expect(second.container.textContent).not.toContain('Device punches');
      await second.unmount();
    });
  });

  describe('G6 the exception list labels each row and links to it', () => {
    it('shows mapped and unmapped exceptions in order and has an empty state', async () => {
      const exceptions: AttendanceExceptionDto[] = [
        {
          kind: 'unmapped_punches',
          employee: null,
          workDate: null,
          detail: 'Device user 99 on Front door: 2 punches with no employee.',
          link: '/settings/people/attendance',
        },
        {
          kind: 'late_beyond_grace',
          employee: employee(),
          workDate: '2026-12-07',
          detail: 'Late by 25 min.',
          link: '/attendance/days/11111111-1111-4111-8111-111111111111/2026-12-07',
        },
      ];
      const view = await mountForm(<ExceptionList exceptions={exceptions} />);
      expect(view.container.textContent).toContain('2 exceptions');
      expect(view.container.textContent).toContain('Unmapped punches');
      expect(view.container.textContent).toContain('Not mapped');
      expect(view.container.textContent).toContain('—');
      expect(
        view.container.querySelector('a[href="/settings/people/attendance"]')?.textContent,
      ).toBe('Open');
      await view.unmount();

      const empty = await mountForm(<ExceptionList exceptions={[]} />);
      expect(empty.container.textContent).toContain('No exceptions this month');
      await empty.unmount();
    });
  });

  describe('G7 the employee record tab shows this month', () => {
    it('loads this employee month without navigation and reports a section failure', async () => {
      mocks.grantScope.mockReturnValue('all');
      const month = monthChoice(undefined, kathmanduDateString(new Date()));
      mocks.listAttendanceDays.mockResolvedValue({
        items: [dayDto({ workDate: month.start })],
        total: 1,
      });
      const node = await EmployeeAttendanceTab({ session, viewer, employeeId: E1 });
      const view = await mountForm(node);
      expect(mocks.listAttendanceDays).toHaveBeenCalledWith(session, {
        employeeId: E1,
        from: month.start,
        to: month.end,
        limit: 100,
      });
      const presentLink = [...view.container.querySelectorAll('a')].find(
        (link) => link.textContent?.trim() === 'Present',
      );
      expect(presentLink?.getAttribute('href')).toBe(
        `/attendance/days/${E1}/${month.start}?from=admin`,
      );
      expect(view.container.textContent).not.toContain('Previous month');
      await view.unmount();

      mocks.listAttendanceDays.mockRejectedValueOnce({ status: 403 });
      const failed = await EmployeeAttendanceTab({ session, viewer, employeeId: E1 });
      const failureView = await mountForm(failed);
      expect(failureView.container.textContent).toContain(
        "You don't have permission to view attendance.",
      );
      await failureView.unmount();
    });
  });
});

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.clearAllMocks();
});

afterEach(() => {
  document.body.innerHTML = '';
});
