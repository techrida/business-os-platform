import type { LeaveTeamCalendarDto } from '@bos/contracts';
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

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
  getLeaveTeamCalendar: vi.fn(),
}));
vi.mock('@/lib/bff', () => ({ requireStaffSession: mocks.requireStaffSession }));
vi.mock('@/lib/people-viewer.server', () => ({ loadPeopleViewer: mocks.loadPeopleViewer }));
vi.mock('@/lib/people-hubs', () => ({ peopleHubTabs: mocks.peopleHubTabs }));
vi.mock('@/lib/api-leave', () => ({ getLeaveTeamCalendar: mocks.getLeaveTeamCalendar }));

const { default: TeamLeavePage } = await import('./page');
const session = { accessToken: 't', orgKind: 'staff', roles: ['line_manager'] } as never;
const viewer = { grants: new Map([['leave.read', 'own']]), employeeId: 'e1', directReportCount: 2 };
const data: LeaveTeamCalendarDto = {
  month: '2083-08',
  from: '2026-11-16',
  to: '2026-12-15',
  days: [],
  rows: [],
};
const render = async (month?: string) =>
  renderToStaticMarkup(
    (await TeamLeavePage({
      searchParams: Promise.resolve(month === undefined ? {} : { month }),
    })) as ReactElement,
  );
const text = (html: string) => html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireStaffSession.mockResolvedValue(session);
  mocks.loadPeopleViewer.mockResolvedValue(viewer);
  mocks.peopleHubTabs.mockReturnValue([{ id: 'people.leave.team' }]);
  mocks.getLeaveTeamCalendar.mockResolvedValue(data);
});

describe('Leave > Team calendar page (PG1)', () => {
  it('opens only for a viewer with reports and loads a valid or current BS month', async () => {
    mocks.loadPeopleViewer.mockResolvedValue({ ...viewer, directReportCount: 0 });
    await expect(render('2083-08')).rejects.toThrow('NOT_FOUND');
    expect(nav.notFound).toHaveBeenCalled();
    expect(mocks.getLeaveTeamCalendar).not.toHaveBeenCalled();

    mocks.loadPeopleViewer.mockResolvedValue(viewer);
    let html = await render('2083-08');
    expect(mocks.requireStaffSession).toHaveBeenCalledWith('/leave/team');
    expect(mocks.getLeaveTeamCalendar).toHaveBeenLastCalledWith(session, '2083-08');
    expect(html).toContain('<h1>Leave</h1>');
    expect(html).toMatch(/aria-label="Team leave, .* 2083"/);

    html = await render('bad');
    expect(mocks.getLeaveTeamCalendar).toHaveBeenLastCalledWith(session, expect.stringMatching(/^\d{4}-\d{2}$/));
    expect(text(html)).toContain('No direct reports');
  });
});
