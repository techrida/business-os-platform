import type { WorkSummaryDto } from '@bos/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Session } from '@/lib/session';
import { textOf } from '@/test/api-fetch-stub';

vi.mock('server-only', () => ({}));
const mocks = vi.hoisted(() => ({ getWorkSummary: vi.fn() }));
vi.mock('@/lib/api-people-me', () => ({ getWorkSummary: mocks.getWorkSummary }));

const { MyDayCard } = await import('./people-my-day');
const { OnLeaveTodayCard, TeamLeaveCard } = await import('./people-leave');
const { PeopleDeskCard } = await import('./people-desk');
const { PEOPLE_OVERVIEW_CARDS } = await import('./people');

const props = { session: {} as Session, can: () => true };
const E1 = '11111111-1111-4111-8111-111111111111';

beforeEach(() => vi.clearAllMocks());

describe('My day card', () => {
  it('My day is empty for a person without a record', async () => {
    mocks.getWorkSummary.mockResolvedValue({
      employeeId: null,
      tiles: [
        {
          key: 'timesheets',
          title: 'Timesheets',
          headline: '8 hours this week',
          lines: [],
          links: [],
        },
      ],
      team: null,
    } satisfies WorkSummaryDto);
    expect(await MyDayCard(props)).toBeNull();

    mocks.getWorkSummary.mockRejectedValue(new Error('down'));
    expect(await MyDayCard(props)).toBeNull();

    mocks.getWorkSummary.mockResolvedValue({
      employeeId: E1,
      tiles: [{ key: 'profile', title: 'My record', headline: null, lines: [], links: [] }],
      team: null,
    } satisfies WorkSummaryDto);
    expect(await MyDayCard(props)).toBeNull();
  });

  it('My day shows the day tiles and the check-in link', async () => {
    mocks.getWorkSummary.mockResolvedValue({
      employeeId: E1,
      tiles: [
        {
          key: 'profile',
          title: 'My record',
          headline: 'Designer',
          lines: [],
          links: [{ label: 'Open my record', href: '/me/profile' }],
        },
        {
          key: 'timesheets',
          title: 'Timesheets',
          headline: '8 hours this week',
          lines: [],
          links: [{ label: 'Open timesheets', href: '/timesheets' }],
        },
        {
          key: 'attendance',
          title: 'Attendance',
          headline: null,
          lines: [],
          links: [{ label: 'Check in', href: '/attendance/check-in' }],
        },
      ],
      team: null,
    } satisfies WorkSummaryDto);
    const html = renderToStaticMarkup(<>{await MyDayCard(props)}</>);
    const text = textOf(html);
    expect(html).toMatch(/<h2[^>]*>My day<\/h2>/);
    expect(html).toMatch(/<a[^>]*href="\/attendance\/check-in"[^>]*>Check in<\/a>/);
    expect(text).toContain('Not checked in');
    expect(html).toMatch(/<h2 id="tile-timesheets"[^>]*>Timesheets<\/h2>/);
    expect(html).toMatch(/<h2 id="tile-attendance"[^>]*>Attendance<\/h2>/);
    expect(html.indexOf('tile-attendance')).toBeLessThan(html.indexOf('tile-timesheets'));
    expect(text).not.toContain('My record');
  });

  it('is registered for every staff member in the your-day slot', () => {
    expect(PEOPLE_OVERVIEW_CARDS).toEqual([
      {
        id: 'people.people-desk',
        slot: 'needs-you',
        order: 20,
        permission: 'people.structure.manage',
        Card: PeopleDeskCard,
      },
      { id: 'people.my-day', slot: 'your-day', order: 10, permission: null, Card: MyDayCard },
      {
        id: 'people.leave.today',
        slot: 'your-numbers',
        order: 20,
        permission: ['approvals.definitions.publish', 'leave.balance.adjust'],
        Card: OnLeaveTodayCard,
      },
      {
        id: 'people.leave.team',
        slot: 'your-numbers',
        order: 30,
        permission: 'project.write',
        Card: TeamLeaveCard,
      },
    ]);
  });
});
