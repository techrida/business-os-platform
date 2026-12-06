// Platform lane: sidebar entries, hub tabs, Settings sections, quick actions and Inbox types. Only Platform units edit this file.
import type {
  InboxTypeEntry,
  NavEntry,
  NavTabEntry,
  QuickActionEntry,
  SettingsEntry,
} from './types';

export const PLATFORM_NAV: readonly NavEntry[] = [];
export const PLATFORM_NAV_TABS: readonly NavTabEntry[] = [];
export const PLATFORM_SETTINGS: readonly SettingsEntry[] = [
  {
    id: 'audit-log',
    label: 'Audit log',
    href: '/settings/audit',
    icon: 'shield-check',
    description: 'Who changed what, and when.',
    permission: 'audit.read',
    ready: false,
    group: 'organisation',
    order: 60,
  },
  {
    id: 'alerts',
    label: 'Alerts',
    href: '/settings/alerts',
    icon: 'mail',
    description: 'Where problems are reported and which alerts are on.',
    permission: 'admin.alerts.write',
    ready: false,
    group: 'organisation',
    order: 70,
  },
  {
    id: 'cost-centres',
    label: 'Cost centres',
    href: '/settings/cost-centres',
    icon: 'layers',
    description: 'The cost centres purchase requests are charged to.',
    permission: 'admin.settings.write',
    ready: false,
    group: 'finance',
    order: 70,
  },
  {
    id: 'api-clients',
    label: 'API clients',
    href: '/settings/integrations/api-clients',
    icon: 'shield-check',
    description: 'Access for other systems that send data to Business OS.',
    permission: 'integrations.api_clients.read',
    ready: false,
    group: 'integrations',
    order: 10,
  },
  {
    id: 'webhooks',
    label: 'Webhooks',
    href: '/settings/integrations/webhooks',
    icon: 'git-branch',
    description: 'Tell another system when something happens here.',
    permission: 'integrations.webhooks.read',
    ready: false,
    group: 'integrations',
    order: 20,
  },
  {
    id: 'connections',
    label: 'Connections',
    href: '/settings/integrations/connections',
    icon: 'repeat',
    description: 'Links to outside services, with a log of every call.',
    permission: 'integrations.connections.read',
    ready: false,
    group: 'integrations',
    order: 30,
  },
];
export const PLATFORM_QUICK_ACTIONS: readonly QuickActionEntry[] = [];
export const PLATFORM_INBOX_TYPES: readonly InboxTypeEntry[] = [
  { documentType: 'project_budget', label: 'Project budget', chip: 'Projects' },
  { documentType: 'change_request', label: 'Change request', chip: 'Projects' },
  { documentType: 'uat_waiver', label: 'UAT waiver', chip: 'Projects' },
  { documentType: 'project_cancellation', label: 'Project cancellation', chip: 'Projects' },
  { documentType: 'timesheet_entry', label: 'Timesheet', chip: 'Timesheets' },
];
