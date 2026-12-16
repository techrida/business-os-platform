import type { ReactElement, ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { AttendanceDayDetailDto, AttendanceDayDto, AttendanceTodayDto } from '@bos/contracts';
import { kathmanduDateString } from '@bos/locale';
import { ApiError } from '@/lib/api-error';
import type { Session } from '@/lib/session';

vi.mock('server-only', () => ({}));
const nav = vi.hoisted(() => ({
  notFound: vi.fn(() => {
    throw new Error('NOT_FOUND');
  }),
}));
vi.mock('next/navigation', () => ({ notFound: nav.notFound }));

const mocks = vi.hoisted(() => ({
  requireStaffSession: vi.fn(),
  loadPeopleViewer: vi.fn(),
  peopleHubTabs: vi.fn(),
  listAttendanceDays: vi.fn(),
  getAttendanceDay: vi.fn(),
  getAttendanceToday: vi.fn(),
  listAttendanceCorrections: vi.fn(),
}));
vi.mock('@/lib/bff', () => ({ requireStaffSession: mocks.requireStaffSession }));
vi.mock('@/lib/people-viewer.server', () => ({ loadPeopleViewer: mocks.loadPeopleViewer }));
vi.mock('@/lib/people-hubs', () => ({ peopleHubTabs: mocks.peopleHubTabs }));
vi.mock('@/lib/grants', () => ({
  hasGrant: (grants: Map<string, string>, permission: string) => grants.has(permission),
  grantScope: (grants: Map<string, string>, permission: string) => grants.get(permission),
}));
vi.mock('@/lib/api-attendance', () => ({
  listAttendanceDays: mocks.listAttendanceDays,
  getAttendanceDay: mocks.getAttendanceDay,
}));
vi.mock('@/lib/api-attendance-checkins', () => ({ getAttendanceToday: mocks.getAttendanceToday }));
vi.mock('@/lib/api-attendance-periods', () => ({
  listAttendanceCorrections: mocks.listAttendanceCorrections,
}));
vi.mock('@/components/people/people-hub-layout', async () => {
  const React = await import('react');
  return {
    PeopleHubLayout: ({
      title,
      activeHref,
      actions,
      children,
    }: {
      title: string;
      activeHref: string;
      actions?: ReactNode;
      children: ReactNode;
    }) =>
      React.createElement(
        'main',
        { 'data-active-href': activeHref },
        React.createElement('h1', null, title),
        actions,
        children,
      ),
  };
});
vi.mock('@/components/people/attendance/my-attendance-month', async () => {
  const React = await import('react');
  return {
    MyAttendanceMonth: ({ label, days }: { label: string; days: readonly unknown[] }) =>
      React.createElement('div', null, `${label}: ${days.length} recorded days`),
  };
});
vi.mock('@/components/people/attendance/team-attendance-table', async () => {
  const React = await import('react');
  return {
    TeamAttendanceTable: ({ date }: { date: string }) =>
      React.createElement('div', null, `Team attendance on ${date}`),
  };
});
vi.mock('@/components/people/attendance/day-detail', async () => {
  const React = await import('react');
  return {
    DayDetail: ({ day }: { day: AttendanceDayDetailDto }) =>
      React.createElement('div', null, `Day detail for ${day.employee.displayName}`),
  };
});
vi.mock('@/components/people/attendance/correction-list', async () => {
  const React = await import('react');
  return {
    CorrectionList: () => React.createElement('div', null, 'Correction list'),
  };
});
vi.mock('@/components/ui/date-picker', async () => {
  const React = await import('react');
  return {
    DatePicker: ({ name, value }: { name: string; value: string }) =>
      React.createElement('input', { name, value, type: 'date' }),
  };
});

const { default: AttendancePage } = await import('./page');
const { default: TeamAttendancePage } = await import('./team/page');
const { default: AttendanceDayPage } = await import('./days/[employeeId]/[date]/page');

const session = { accessToken: 'test', orgKind: 'staff', roles: ['founder'] } as Session;
const EMPLOYEE_ID = '00000000-0000-4000-8000-0000000000e1';
const WORK_DATE = '2026-12-07';
const employee = {
  id: EMPLOYEE_ID,
  employeeNo: 'EMP-001',
  displayName: 'Anita Break',
  userId: '00000000-0000-4000-8000-0000000000e2',
};
const day = {
  id: EMPLOYEE_ID,
  employeeId: EMPLOYEE_ID,
  employee,
  workDate: WORK_DATE,
  status: 'present',
  dayKind: 'workday',
  firstIn: null,
  lastOut: null,
} as unknown as AttendanceDayDto;
const detail = {
  ...day,
  sources: [],
  checkins: [],
  corrections: [],
} as unknown as AttendanceDayDetailDto;
const todayDto = (date: string) =>
  ({
    workDate: date,
    state: 'checked_in',
    lastCheckin: { serverTime: `${date}T03:15:00.000Z` },
  }) as unknown as AttendanceTodayDto;

const tab = (id: string, label: string, href: string) => ({
  id,
  hub: 'attendance',
  label,
  href,
  order: 10,
  permission: 'attendance.read',
  scope: 'any',
  ready: true,
});
const mineTabs = [
  tab('people.attendance.mine', 'Mine', '/attendance'),
  tab('people.attendance.corrections', 'Corrections', '/attendance/corrections'),
];
const grantsOf = (readScope: string | undefined, extra: readonly [string, string][] = []) => {
  const grants = new Map<string, string>(extra);
  if (readScope) grants.set('attendance.read', readScope);
  return grants;
};
const viewer = (
  grants: Map<string, string>,
  employeeId: string | null = EMPLOYEE_ID,
  directReportCount = 0,
) => ({ grants, employeeId, directReportCount });
const htmlOf = (element: ReactElement) => renderToStaticMarkup(element);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireStaffSession.mockResolvedValue(session);
  mocks.loadPeopleViewer.mockResolvedValue(viewer(grantsOf('own')));
  mocks.peopleHubTabs.mockReturnValue(mineTabs);
  mocks.listAttendanceDays.mockResolvedValue({ items: [day], total: 1 });
  mocks.getAttendanceDay.mockResolvedValue(detail);
  mocks.getAttendanceToday.mockResolvedValue(todayDto(WORK_DATE));
  mocks.listAttendanceCorrections.mockResolvedValue({ items: [], total: 0 });
});

describe('Attendance pages', () => {
  it('PG1 shows today, this month and correction actions only when allowed', async () => {
    const today = kathmanduDateString(new Date());
    const month = (await import('@/components/people/attendance/attendance-views')).monthChoice(
      undefined,
      today,
    );
    mocks.loadPeopleViewer.mockResolvedValue(
      viewer(
        grantsOf('own', [
          ['attendance.checkin', 'own'],
          ['attendance.correct', 'own'],
        ]),
      ),
    );
    mocks.getAttendanceToday.mockResolvedValue(todayDto(today));

    const html = htmlOf(
      (await AttendancePage({ searchParams: Promise.resolve({}) })) as ReactElement,
    );
    expect(html).toContain('Checked in at 09:00');
    expect(html).toContain('My attendance: 1 recorded days');
    expect(html).toContain('href="/attendance/check-in">Check out</a>');
    expect(html).toContain('href="/attendance/corrections/new">Request correction</a>');
    expect(mocks.listAttendanceDays).toHaveBeenCalledWith(session, {
      view: 'mine',
      from: month.start,
      to: month.end,
      limit: 100,
    });
    expect(mocks.listAttendanceCorrections).toHaveBeenCalledWith(session, {
      view: 'mine',
      limit: 5,
    });

    vi.clearAllMocks();
    mocks.requireStaffSession.mockResolvedValue(session);
    mocks.loadPeopleViewer.mockResolvedValue(
      viewer(grantsOf('own', [['attendance.checkin', 'own']])),
    );
    mocks.peopleHubTabs.mockReturnValue([mineTabs[0]]);
    mocks.listAttendanceDays.mockResolvedValue({ items: [day], total: 1 });
    mocks.getAttendanceToday.mockResolvedValue(todayDto(today));
    mocks.listAttendanceCorrections.mockResolvedValue({ items: [], total: 0 });
    const noCorrection = htmlOf(
      (await AttendancePage({ searchParams: Promise.resolve({}) })) as ReactElement,
    );
    expect(noCorrection).not.toContain('Request correction');
    expect(noCorrection).not.toContain('My corrections');
    expect(mocks.listAttendanceCorrections).not.toHaveBeenCalled();

    vi.clearAllMocks();
    mocks.requireStaffSession.mockResolvedValue(session);
    mocks.loadPeopleViewer.mockResolvedValue(viewer(grantsOf('own'), null));
    mocks.peopleHubTabs.mockReturnValue([mineTabs[0]]);
    const noEmployee = htmlOf(
      (await AttendancePage({ searchParams: Promise.resolve({}) })) as ReactElement,
    );
    expect(noEmployee).toContain('No employee record yet');
    expect(mocks.listAttendanceDays).not.toHaveBeenCalled();
    expect(mocks.getAttendanceToday).not.toHaveBeenCalled();

    mocks.loadPeopleViewer.mockResolvedValue(viewer(grantsOf(undefined)));
    mocks.peopleHubTabs.mockReturnValue([]);
    await expect(AttendancePage({ searchParams: Promise.resolve({}) })).rejects.toThrow(
      'NOT_FOUND',
    );
    expect(nav.notFound).toHaveBeenCalled();
  });

  it('PG2 validates the team date and never requests detail records', async () => {
    const today = kathmanduDateString(new Date());
    const team = tab('people.attendance.team', 'Team', '/attendance/team');
    mocks.loadPeopleViewer.mockResolvedValue(viewer(grantsOf('team'), EMPLOYEE_ID, 2));
    mocks.peopleHubTabs.mockReturnValue([...mineTabs, team]);

    const html = htmlOf(
      (await TeamAttendancePage({
        searchParams: Promise.resolve({ date: '2999-01-01' }),
      })) as ReactElement,
    );
    expect(html).toContain(`Team attendance on ${today}`);
    expect(mocks.listAttendanceDays).toHaveBeenCalledWith(session, {
      view: 'team',
      from: today,
      to: today,
      limit: 500,
    });
    expect(mocks.getAttendanceDay).not.toHaveBeenCalled();

    mocks.loadPeopleViewer.mockResolvedValue(viewer(grantsOf('team'), EMPLOYEE_ID, 0));
    mocks.peopleHubTabs.mockReturnValue(mineTabs);
    await expect(TeamAttendancePage({ searchParams: Promise.resolve({}) })).rejects.toThrow(
      'NOT_FOUND',
    );
  });

  it('PG3 renders the employee day, preserves correction access and falls back from a hidden tab', async () => {
    mocks.loadPeopleViewer.mockResolvedValue(
      viewer(grantsOf('all', [['attendance.correct', 'all']])),
    );
    mocks.peopleHubTabs.mockReturnValue([
      mineTabs[0],
      tab('people.attendance.all', 'All', '/attendance/admin'),
      mineTabs[1],
    ]);

    const html = htmlOf(
      (await AttendanceDayPage({
        params: Promise.resolve({ employeeId: EMPLOYEE_ID, date: WORK_DATE }),
        searchParams: Promise.resolve({ from: 'team' }),
      })) as ReactElement,
    );
    expect(mocks.getAttendanceDay).toHaveBeenCalledWith(session, EMPLOYEE_ID, WORK_DATE);
    expect(html).toContain('data-active-href="/attendance"');
    expect(html).toContain('Day detail for Anita Break');
    expect(html).toContain(
      `href="/attendance/corrections/new?date=${WORK_DATE}&amp;employeeId=${EMPLOYEE_ID}">Request correction</a>`,
    );

    mocks.getAttendanceDay.mockRejectedValue(new ApiError(404, 'missing'));
    await expect(
      AttendanceDayPage({
        params: Promise.resolve({ employeeId: EMPLOYEE_ID, date: WORK_DATE }),
        searchParams: Promise.resolve({}),
      }),
    ).rejects.toThrow('NOT_FOUND');
    expect(nav.notFound).toHaveBeenCalled();
  });
});
