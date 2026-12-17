import type { AccessScope, Permission } from '@bos/contracts';
import { describe, expect, it } from 'vitest';

import {
  ATTENDANCE_ADMIN_LINKS,
  PEOPLE_HUB_TABS,
  type PeopleHubTab,
  type PeopleViewer,
  peopleHubTabs,
  visiblePeopleTabs,
} from '@/lib/people-hubs';

function tab(over: Partial<PeopleHubTab> & Pick<PeopleHubTab, 'id'>): PeopleHubTab {
  return {
    hub: 'leave',
    label: over.id,
    href: `/${over.id}`,
    order: 10,
    permission: 'leave.read',
    scope: 'any',
    ready: true,
    ...over,
  };
}

function viewer(grants: [Permission, AccessScope][], directReportCount = 0): PeopleViewer {
  return { grants: new Map(grants), employeeId: 'e1', directReportCount };
}

const ids = (tabs: readonly PeopleHubTab[]) => tabs.map((t) => t.id);

/** The tabs whose pages have shipped; every other tab stays not ready. */
const SHIPPED_TABS: readonly string[] = [
  'people.attendance.mine',
  'people.attendance.team',
  'people.attendance.all',
  'people.attendance.admin.register',
  'people.attendance.admin.exceptions',
  'people.performance.cycles',
  'people.performance.mine',
  'people.performance.team',
  'people.leave.mine',
  'people.leave.team',
  'people.leave.requests',
  'people.leave.balances',
  'people.expenses.mine',
  'people.expenses.advances',
  'people.expenses.team',
  'people.expenses.all',
  'people.attendance.admin.imports',
  'people.attendance.corrections',
  'people.attendance.admin.periods',
  'people.employees.directory',
  'people.employees.structure',
  'people.employees.gaps',
];

describe('People hub tabs', () => {
  it('declares every tab not ready, except the shipped ones', () => {
    for (const t of [...PEOPLE_HUB_TABS, ...ATTENDANCE_ADMIN_LINKS])
      expect([t.id, t.ready]).toEqual([t.id, SHIPPED_TABS.includes(t.id)]);
  });

  it('gives every tab a unique id', () => {
    const all = ids([...PEOPLE_HUB_TABS, ...ATTENDANCE_ADMIN_LINKS]);
    expect(new Set(all).size).toBe(all.length);
    expect(all).toHaveLength(22);
  });

  it('shows an any tab to a holder at any scope', () => {
    const tabs = [tab({ id: 'a', scope: 'any' })];
    expect(ids(visiblePeopleTabs(tabs, viewer([['leave.read', 'own']])))).toEqual(['a']);
    expect(ids(visiblePeopleTabs(tabs, viewer([['leave.read', 'all']])))).toEqual(['a']);
    expect(ids(visiblePeopleTabs(tabs, viewer([['expense.read', 'all']])))).toEqual([]);
  });

  it('shows a team tab only with a direct report', () => {
    const tabs = [tab({ id: 't', scope: 'team' })];
    expect(ids(visiblePeopleTabs(tabs, viewer([['leave.read', 'own']], 0)))).toEqual([]);
    expect(ids(visiblePeopleTabs(tabs, viewer([['leave.read', 'own']], 2)))).toEqual(['t']);
    expect(ids(visiblePeopleTabs(tabs, viewer([], 2)))).toEqual([]);
  });

  it('shows an all tab only at scope all', () => {
    const tabs = [tab({ id: 'x', scope: 'all' })];
    expect(ids(visiblePeopleTabs(tabs, viewer([['leave.read', 'own']], 3)))).toEqual([]);
    expect(ids(visiblePeopleTabs(tabs, viewer([['leave.read', 'all']])))).toEqual(['x']);
  });

  it('hides a tab that is not ready', () => {
    const tabs = [tab({ id: 'n', ready: false })];
    expect(ids(visiblePeopleTabs(tabs, viewer([['leave.read', 'all']], 1)))).toEqual([]);
  });

  it('sorts by order', () => {
    const tabs = [
      tab({ id: 'c', order: 30 }),
      tab({ id: 'b', order: 10 }),
      tab({ id: 'a', order: 10 }),
    ];
    const shown = visiblePeopleTabs(tabs, viewer([['leave.read', 'own']]));
    expect(ids(shown)).toEqual(['a', 'b', 'c']);
    expect(ids(tabs)).toEqual(['c', 'b', 'a']);
  });

  it("peopleHubTabs keeps only the hub's tabs", () => {
    // Only shipped tabs show; a hub shows its tabs once their pages ship.
    const all: [Permission, AccessScope][] = [
      ['leave.read', 'all'],
      ['attendance.read', 'all'],
      ['expense.read', 'all'],
      ['employee.directory.read', 'all'],
      ['performance.read', 'all'],
    ];
    expect(peopleHubTabs('leave', viewer(all, 1)).map((t) => t.id)).toEqual([
      'people.leave.mine',
      'people.leave.team',
      'people.leave.requests',
      'people.leave.balances',
    ]);
    expect(PEOPLE_HUB_TABS.filter((t) => t.hub === 'leave').map((t) => t.id)).toEqual([
      'people.leave.mine',
      'people.leave.team',
      'people.leave.requests',
      'people.leave.balances',
    ]);
  });
});
