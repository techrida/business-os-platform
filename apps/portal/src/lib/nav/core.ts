// Platform's customer portal links. Only Platform units edit this file.
import type { PortalNavLink } from './types';

export const CORE_PORTAL_LINKS: readonly PortalNavLink[] = [
  { id: 'core.home', label: 'Home', href: '/', owns: ['/'], order: 5, ready: true },
  {
    id: 'core.quotations',
    label: 'Quotations',
    href: '/quotations',
    owns: ['/quotations'],
    order: 10,
    ready: true,
  },
  {
    id: 'core.projects',
    label: 'Projects',
    href: '/projects',
    owns: ['/projects', '/milestones'],
    order: 70,
    ready: true,
  },
  {
    id: 'core.billing',
    label: 'Billing',
    href: '/invoices',
    owns: ['/invoices', '/payments', '/statement'],
    order: 80,
    ready: true,
  },
  {
    id: 'core.kyb',
    label: 'KYB',
    href: '/kyb',
    owns: ['/kyb'],
    order: 85,
    ready: true,
    adminOnly: true,
  },
  {
    id: 'core.users',
    label: 'Users',
    href: '/users',
    owns: ['/users'],
    order: 90,
    ready: true,
    adminOnly: true,
  },
];
