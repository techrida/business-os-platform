// The scope tabs of the five People hubs (P7, H01; plan names/people/ui.md section 1c). A registry tab can test a
// permission but not a grant's scope or "has direct reports", so these hubs draw their tabs in the page.
import type { Permission } from '@bos/contracts';

import type { Grants } from '@/lib/grants';

export type PeopleHubId = 'attendance' | 'leave' | 'expenses' | 'employees' | 'performance';

/** `any`: the permission is held at any scope. `team`: held, and the viewer has a direct report. `all`: held at scope `all`. */
export type PeopleTabScope = 'any' | 'team' | 'all';

export interface PeopleHubTab {
  /** `people.<hub>.<kebab-name>`, for example `people.leave.team`. Never changes once merged. */
  id: string;
  hub: PeopleHubId;
  label: string;
  href: string;
  /** Ascending. */
  order: number;
  permission: Permission;
  scope: PeopleTabScope;
  /** False until the tab's page exists. */
  ready: boolean;
}

export interface PeopleViewer {
  grants: Grants;
  /** The viewer's own employee row in the acting entity, or `null`. */
  employeeId: string | null;
  directReportCount: number;
}

export const PEOPLE_HUB_TABS: readonly PeopleHubTab[] = [
  {
    id: 'people.attendance.mine',
    hub: 'attendance',
    label: 'Mine',
    href: '/attendance',
    order: 10,
    permission: 'attendance.read',
    scope: 'any',
    ready: false,
  },
  {
    id: 'people.attendance.team',
    hub: 'attendance',
    label: 'Team',
    href: '/attendance/team',
    order: 20,
    permission: 'attendance.read',
    scope: 'team',
    ready: false,
  },
  {
    id: 'people.attendance.all',
    hub: 'attendance',
    label: 'All',
    href: '/attendance/admin',
    order: 30,
    permission: 'attendance.read',
    scope: 'all',
    ready: false,
  },
  {
    id: 'people.attendance.corrections',
    hub: 'attendance',
    label: 'Corrections',
    href: '/attendance/corrections',
    order: 40,
    permission: 'attendance.read',
    scope: 'any',
    ready: false,
  },
  {
    id: 'people.leave.mine',
    hub: 'leave',
    label: 'Mine',
    href: '/leave',
    order: 10,
    permission: 'leave.read',
    scope: 'any',
    ready: false,
  },
  {
    id: 'people.leave.team',
    hub: 'leave',
    label: 'Team calendar',
    href: '/leave/team',
    order: 20,
    permission: 'leave.read',
    scope: 'team',
    ready: false,
  },
  {
    id: 'people.leave.requests',
    hub: 'leave',
    label: 'Requests',
    href: '/leave/requests',
    order: 30,
    permission: 'leave.read',
    scope: 'all',
    ready: false,
  },
  {
    id: 'people.leave.balances',
    hub: 'leave',
    label: 'Balances',
    href: '/leave/admin',
    order: 40,
    permission: 'leave.read',
    scope: 'all',
    ready: false,
  },
  {
    id: 'people.expenses.mine',
    hub: 'expenses',
    label: 'My claims',
    href: '/expenses',
    order: 10,
    permission: 'expense.read',
    scope: 'any',
    ready: false,
  },
  {
    id: 'people.expenses.advances',
    hub: 'expenses',
    label: 'Advances',
    href: '/expenses/advances',
    order: 20,
    permission: 'expense.read',
    scope: 'any',
    ready: false,
  },
  {
    id: 'people.expenses.team',
    hub: 'expenses',
    label: 'Team',
    href: '/expenses/team',
    order: 30,
    permission: 'expense.read',
    scope: 'team',
    ready: false,
  },
  {
    id: 'people.expenses.all',
    hub: 'expenses',
    label: 'All',
    href: '/expenses/all',
    order: 40,
    permission: 'expense.read',
    scope: 'all',
    ready: false,
  },
  {
    id: 'people.employees.directory',
    hub: 'employees',
    label: 'Directory',
    href: '/people',
    order: 10,
    permission: 'employee.directory.read',
    scope: 'any',
    ready: false,
  },
  {
    id: 'people.employees.structure',
    hub: 'employees',
    label: 'Structure',
    href: '/people/structure',
    order: 20,
    permission: 'employee.directory.read',
    scope: 'any',
    ready: false,
  },
  {
    id: 'people.employees.gaps',
    hub: 'employees',
    label: 'Gaps',
    href: '/people/gaps',
    order: 30,
    permission: 'people.structure.manage',
    scope: 'any',
    ready: false,
  },
  {
    id: 'people.performance.mine',
    hub: 'performance',
    label: 'My reviews',
    href: '/performance',
    order: 10,
    permission: 'performance.read',
    scope: 'any',
    ready: false,
  },
  {
    id: 'people.performance.team',
    hub: 'performance',
    label: 'Team',
    href: '/performance/team',
    order: 20,
    permission: 'performance.read',
    scope: 'team',
    ready: false,
  },
  {
    id: 'people.performance.cycles',
    hub: 'performance',
    label: 'Cycles',
    href: '/performance/cycles',
    order: 30,
    permission: 'performance.manage',
    scope: 'any',
    ready: false,
  },
];

export const ATTENDANCE_ADMIN_LINKS: readonly PeopleHubTab[] = [
  {
    id: 'people.attendance.admin.register',
    hub: 'attendance',
    label: 'Register',
    href: '/attendance/admin',
    order: 10,
    permission: 'attendance.read',
    scope: 'all',
    ready: false,
  },
  {
    id: 'people.attendance.admin.exceptions',
    hub: 'attendance',
    label: 'Exceptions',
    href: '/attendance/exceptions',
    order: 20,
    permission: 'attendance.raw.read',
    scope: 'any',
    ready: false,
  },
  {
    id: 'people.attendance.admin.imports',
    hub: 'attendance',
    label: 'Imports',
    href: '/attendance/imports',
    order: 30,
    permission: 'attendance.raw.read',
    scope: 'any',
    ready: false,
  },
  {
    id: 'people.attendance.admin.periods',
    hub: 'attendance',
    label: 'Periods',
    href: '/attendance/periods',
    order: 40,
    permission: 'attendance.read',
    scope: 'all',
    ready: false,
  },
];

export function visiblePeopleTabs(
  tabs: readonly PeopleHubTab[],
  viewer: PeopleViewer,
): readonly PeopleHubTab[] {
  // The map is read directly: hasGrant and grantScope live in grants.ts, which imports server-only.
  return tabs
    .filter((tab) => {
      if (!tab.ready) return false;
      switch (tab.scope) {
        case 'any':
          return viewer.grants.has(tab.permission);
        case 'team':
          return viewer.grants.has(tab.permission) && viewer.directReportCount > 0;
        case 'all':
          return viewer.grants.get(tab.permission) === 'all';
      }
    })
    .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
}

export function peopleHubTabs(hub: PeopleHubId, viewer: PeopleViewer): readonly PeopleHubTab[] {
  return visiblePeopleTabs(
    PEOPLE_HUB_TABS.filter((t) => t.hub === hub),
    viewer,
  );
}
