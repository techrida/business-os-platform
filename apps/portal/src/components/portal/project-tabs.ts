// The Projects tab bar of the customer portal: the projects list and the milestones (payment schedules) page.
import type { PortalTab } from './portal-tabs';
export const PROJECT_TABS: readonly PortalTab[] = [
  { label: 'Projects', href: '/projects', owns: ['/projects'] },
  { label: 'Milestones', href: '/milestones', owns: ['/milestones'] },
];
