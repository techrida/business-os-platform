// Commercial lane: customer portal links. Only Commercial units edit this file.
import type { PortalNavLink } from './types';

export const COMMERCIAL_PORTAL_LINKS: readonly PortalNavLink[] = [
  {
    id: 'commercial.contracts',
    label: 'Contracts',
    href: '/contracts',
    icon: 'list-checks',
    owns: ['/contracts'],
    order: 60,
    ready: true,
    permission: 'portal.contract.read',
  },
];
