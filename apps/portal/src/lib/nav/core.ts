// Platform's customer portal links. Only Platform units edit this file.
import type { PortalNavLink } from './types';

export const CORE_PORTAL_LINKS: readonly PortalNavLink[] = [
  { id: 'core.home', label: 'Home', href: '/', icon: 'home', owns: ['/'], order: 5, ready: true },
  {
    id: 'core.quotations',
    label: 'Quotations',
    href: '/quotations',
    icon: 'file-text',
    owns: ['/quotations'],
    order: 10,
    ready: true,
  },
  {
    id: 'core.projects',
    label: 'Projects',
    href: '/projects',
    icon: 'layers',
    owns: ['/projects', '/milestones'],
    order: 70,
    ready: true,
  },
  {
    id: 'core.billing',
    label: 'Billing',
    href: '/invoices',
    icon: 'receipt',
    owns: ['/invoices', '/payments', '/statement'],
    order: 80,
    ready: true,
  },
  {
    id: 'core.kyb',
    label: 'KYB',
    href: '/kyb',
    icon: 'shield-check',
    owns: ['/kyb'],
    order: 85,
    ready: true,
    adminOnly: true,
  },
  {
    id: 'core.users',
    label: 'Users',
    href: '/users',
    icon: 'users',
    owns: ['/users'],
    order: 90,
    ready: true,
    adminOnly: true,
  },
];
