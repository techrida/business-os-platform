// Commercial lane: sidebar entries, hub tabs, Settings sections, quick actions and Inbox types. Only Commercial units edit this file.
import type {
  InboxTypeEntry,
  NavEntry,
  NavTabEntry,
  QuickActionEntry,
  SettingsEntry,
} from './types';

export const COMMERCIAL_NAV: readonly NavEntry[] = [
  {
    id: 'commercial.contracts',
    group: 'crm',
    order: 65,
    label: 'Contracts',
    href: '/contracts',
    icon: 'file-text',
    phase: 'P7',
    permission: 'contract.read',
  },
  {
    id: 'commercial.reports',
    group: 'insights',
    order: 10,
    label: 'Reports',
    href: '/reports',
    icon: 'trending-up',
    phase: 'P7',
  },
];
export const COMMERCIAL_NAV_TABS: readonly NavTabEntry[] = [
  {
    id: 'commercial.contracts.all',
    entry: 'commercial.contracts',
    label: 'All',
    href: '/contracts',
    order: 10,
    permission: 'contract.read',
    ready: true,
  },
  {
    id: 'commercial.contracts.awaiting-signature',
    entry: 'commercial.contracts',
    label: 'Awaiting signature',
    href: '/contracts?view=awaiting_signature',
    order: 20,
    permission: 'contract.read',
    ready: false,
  },
  {
    id: 'commercial.contracts.templates',
    entry: 'commercial.contracts',
    label: 'Templates',
    href: '/settings/documents/templates?documentType=contract',
    order: 30,
    permission: 'templates.manage',
    ready: true,
  },
  {
    id: 'commercial.receivables.aging',
    entry: 'core.receivables',
    label: 'Aging',
    href: '/receivables/aging',
    order: 10,
    permission: 'ar.read',
    ready: true,
  },
  {
    id: 'commercial.receivables.statements',
    entry: 'core.receivables',
    label: 'Statements',
    href: '/receivables/statements',
    order: 20,
    permission: 'ar.read',
    ready: false,
  },
  {
    id: 'commercial.receivables.reminders',
    entry: 'core.receivables',
    label: 'Reminders',
    href: '/receivables/reminders',
    order: 30,
    permission: ['settings.finance.write', 'admin.settings.write'],
    ready: false,
  },
];
export const COMMERCIAL_SETTINGS: readonly SettingsEntry[] = [
  {
    id: 'commercial.templates',
    group: 'company-setup',
    order: 25,
    label: 'Templates',
    href: '/settings/documents/templates',
    icon: 'layout-template',
    description: 'Wording and blocks of quotations and contracts.',
    permission: 'templates.manage',
    ready: true,
  },
];
export const COMMERCIAL_QUICK_ACTIONS: readonly QuickActionEntry[] = [];
export const COMMERCIAL_INBOX_TYPES: readonly InboxTypeEntry[] = [
  { documentType: 'contract_version', label: 'Contract', chip: 'Contracts' },
];
