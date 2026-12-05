// The customer portal links that existed before the link registry.
import type { PortalNavLink } from './types';

export const CORE_PORTAL_LINKS: readonly PortalNavLink[] = [
  {
    id: 'core.quotations',
    label: 'Quotations',
    href: '/',
    owns: ['/', '/quotations'],
    order: 10,
    ready: true,
  },
  {
    id: 'core.projects',
    label: 'Projects',
    href: '/projects',
    owns: ['/projects'],
    order: 20,
    ready: true,
  },
  {
    id: 'core.milestones',
    label: 'Milestones',
    href: '/milestones',
    owns: ['/milestones'],
    order: 30,
    ready: true,
  },
  {
    id: 'core.invoices',
    label: 'Invoices',
    href: '/invoices',
    owns: ['/invoices'],
    order: 40,
    ready: true,
  },
  {
    id: 'core.payments',
    label: 'Payments',
    href: '/payments',
    owns: ['/payments'],
    order: 50,
    ready: true,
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
