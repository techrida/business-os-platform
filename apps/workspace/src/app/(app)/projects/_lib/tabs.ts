import type { Permission } from '@bos/contracts';

export interface ProjectTab {
  readonly label: string;
  readonly suffix: string;
  readonly permissions: readonly Permission[];
}

export const PROJECT_TABS = [
  { label: 'Overview', suffix: '', permissions: [] },
  { label: 'Board', suffix: '/board', permissions: ['pm.work_item.read'] },
  { label: 'Milestones', suffix: '/milestones', permissions: ['pm.work_item.read'] },
  { label: 'Cycles', suffix: '/cycles', permissions: ['pm.work_item.read'] },
  { label: 'Budget', suffix: '/budget', permissions: ['project.budget.read'] },
  {
    label: 'Change Requests',
    suffix: '/change-requests',
    permissions: ['change_request.read'],
  },
  { label: 'UAT', suffix: '/uat', permissions: ['uat.read'] },
  { label: 'Closure', suffix: '/closure', permissions: [] },
  // Keep the pre-existing billing tab and its manage grant while gating the P7 tabs above.
  {
    label: 'Billing rates',
    suffix: '/billing-rates',
    permissions: ['project.billing_rates.manage'],
  },
] as const satisfies readonly ProjectTab[];

export function visibleProjectTabs(
  has: (permission: Permission) => boolean,
): { label: string; suffix: string }[] {
  return PROJECT_TABS.filter((tab) => tab.permissions.every(has)).map(({ label, suffix }) => ({
    label,
    suffix,
  }));
}
