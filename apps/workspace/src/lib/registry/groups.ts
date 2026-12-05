import type { NavGroupDef, SettingsGroupDef } from './types';

export const NAV_GROUP_DEFS: readonly NavGroupDef[] = [
  { id: 'overview', label: 'Overview' },
  { id: 'work', label: 'Work' },
  { id: 'crm', label: 'CRM' },
  { id: 'sales-management', label: 'Sales Management' },
  { id: 'sales', label: 'Sales' },
  { id: 'payments', label: 'Payments' },
  { id: 'purchasing', label: 'Purchases' },
  { id: 'payables', label: 'Payables' },
  { id: 'inventory', label: 'Inventory' },
  { id: 'projects', label: 'Delivery' },
  { id: 'people', label: 'People' },
  { id: 'finance', label: 'Finance' },
  { id: 'insights', label: 'Insights' },
  { id: 'system', label: 'System' },
];

export const SETTINGS_GROUP_DEFS: readonly SettingsGroupDef[] = [
  {
    id: 'company-setup',
    label: 'Company',
    href: '/settings/company-setup',
    icon: 'building',
    description: 'Company profile, document templates, number and date format, and saved terms.',
  },
  {
    id: 'organisation',
    label: 'Organisation',
    href: '/settings/organisation',
    icon: 'users',
    description: 'Users, departments, access controls and approval workflows.',
  },
  {
    id: 'finance',
    label: 'Finance',
    href: '/settings/finance',
    icon: 'banknote',
    description: 'Currencies, exchange rates, tax codes and document numbering.',
  },
  {
    id: 'sales-and-purchasing',
    label: 'Sales and purchasing',
    href: '/settings/sales-and-purchasing',
    icon: 'trending-up',
    description: 'Quotation, deal, billing schedule and purchasing defaults.',
  },
  {
    id: 'people',
    label: 'People',
    href: '/settings/people',
    icon: 'users',
    description: 'Leave, attendance, expenses and payroll setup.',
  },
  {
    id: 'inventory',
    label: 'Inventory',
    href: '/settings/inventory',
    icon: 'layers',
    description: 'Items, warehouses and stock rules.',
  },
  {
    id: 'integrations',
    label: 'Integrations',
    href: '/settings/integrations',
    icon: 'git-branch',
    description: 'API clients, webhooks and connections to other systems.',
  },
];
