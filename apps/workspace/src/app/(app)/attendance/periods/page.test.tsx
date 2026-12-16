import type { AttendancePeriodDto } from '@bos/contracts';
import { bsMonthOfDay, kathmanduDateString } from '@bos/locale';
import type { ReactElement, ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Session } from '@/lib/session';

vi.mock('server-only', () => ({}));
const nav = vi.hoisted(() => ({
  notFound: vi.fn(() => {
    throw new Error('NEXT_NOT_FOUND');
  }),
}));
vi.mock('next/navigation', () => ({ notFound: nav.notFound }));
vi.mock('@/components/people/people-hub-layout', () => ({
  PeopleHubLayout: ({ children }: { children: ReactNode }) => <main>{children}</main>,
}));
const ui = vi.hoisted(() => ({ periodList: vi.fn() }));
vi.mock('@/components/people/attendance/admin-nav', () => ({
  AttendanceAdminNav: ({ activeHref }: { activeHref: string }) => (
    <nav>Attendance admin: {activeHref}</nav>
  ),
}));
vi.mock('@/components/people/attendance/period-list', () => ({
  PeriodList: (props: unknown) => {
    ui.periodList(props);
    return <div>Period list</div>;
  },
}));
const bff = vi.hoisted(() => ({ requireStaffSession: vi.fn() }));
vi.mock('@/lib/bff', () => bff);
const grants = vi.hoisted(() => ({ hasGrant: vi.fn(), grantScope: vi.fn() }));
vi.mock('@/lib/grants', () => grants);
const viewer = vi.hoisted(() => ({ loadPeopleViewer: vi.fn() }));
vi.mock('@/lib/people-viewer.server', () => viewer);
const api = vi.hoisted(() => ({ ensureAttendancePeriods: vi.fn() }));
vi.mock('@/lib/api-attendance-periods', () => api);

const { default: AttendancePeriodsPage } = await import('./page');

const session = { accessToken: 't', orgKind: 'staff', roles: ['hr'] } as Session;
const period: AttendancePeriodDto = {
  id: '00000000-0000-4000-8000-0000000000d1',
  periodStart: '2026-10-18',
  periodEnd: '2026-11-16',
  bsYear: 2083,
  bsMonth: 7,
  status: 'open',
  lockCount: 0,
  lockedBy: null,
  lockedAt: null,
  reopenRequestId: null,
  version: 1,
  createdAt: '2026-11-01T00:00:00.000Z',
  updatedAt: '2026-11-01T00:00:00.000Z',
  label: 'Kartik 2083',
  queuedDays: 0,
  registerStatus: null,
  lockedByName: null,
};

const setViewer = (entries: [string, string][]) => {
  const map = new Map(entries);
  viewer.loadPeopleViewer.mockResolvedValue({
    grants: map,
    employeeId: null,
    directReportCount: 0,
  });
  grants.hasGrant.mockImplementation((g: ReadonlyMap<string, string>, permission: string) =>
    g.has(permission),
  );
  grants.grantScope.mockImplementation((g: ReadonlyMap<string, string>, permission: string) =>
    g.get(permission),
  );
};

const render = async (bsYear?: string) =>
  renderToStaticMarkup(
    (await AttendancePeriodsPage({
      searchParams: Promise.resolve(bsYear === undefined ? {} : { bsYear }),
    })) as ReactElement,
  );

beforeEach(() => {
  vi.clearAllMocks();
  bff.requireStaffSession.mockResolvedValue(session);
  api.ensureAttendancePeriods.mockResolvedValue([period]);
});

describe('attendance periods page', () => {
  it('PG3 the periods page is for readers of all attendance', async () => {
    setViewer([['attendance.read', 'own']]);
    await expect(render()).rejects.toThrow('NEXT_NOT_FOUND');
    expect(nav.notFound).toHaveBeenCalled();
    expect(api.ensureAttendancePeriods).not.toHaveBeenCalled();

    setViewer([
      ['attendance.read', 'all'],
      ['attendance.period.lock', 'all'],
    ]);
    const html = await render();
    expect(api.ensureAttendancePeriods).toHaveBeenCalledWith(session, {
      bsYear: bsMonthOfDay(kathmanduDateString(new Date())).bsYear,
    });
    expect(html).toContain('Attendance admin: /attendance/periods');
    expect(html).toContain('Period list');
    const props = ui.periodList.mock.calls[0]?.[0] as {
      periods: AttendancePeriodDto[];
      canLock: boolean;
      reopenScopes: string[];
    };
    expect(props.periods).toEqual([period]);
    expect(props.canLock).toBe(true);
    expect(props.reopenScopes).toEqual(['period_and_register']);
  });
});
