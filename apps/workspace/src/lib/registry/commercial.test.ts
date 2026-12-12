import { describe, expect, it } from 'vitest';

import {
  COMMERCIAL_INBOX_TYPES,
  COMMERCIAL_NAV,
  COMMERCIAL_NAV_TABS,
  COMMERCIAL_QUICK_ACTIONS,
  COMMERCIAL_SETTINGS,
} from './commercial';

describe('Commercial registry (C00)', () => {
  it('declares Contracts and Reports with their final address, both shown', () => {
    expect(COMMERCIAL_NAV).toEqual([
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
    ]);
  });

  it('declares the six hub tabs, All, Templates, Aging, Statements and Reminders ready', () => {
    expect(COMMERCIAL_NAV_TABS).toEqual([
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
        ready: true,
      },
      {
        id: 'commercial.receivables.reminders',
        entry: 'core.receivables',
        label: 'Reminders',
        href: '/receivables/reminders',
        order: 30,
        permission: ['settings.finance.write', 'admin.settings.write'],
        ready: true,
      },
    ]);
    expect(COMMERCIAL_NAV_TABS.filter((tab) => tab.ready).map((tab) => tab.id)).toEqual([
      'commercial.contracts.all',
      'commercial.contracts.templates',
      'commercial.receivables.aging',
      'commercial.receivables.statements',
      'commercial.receivables.reminders',
    ]);
  });

  it('declares the Templates settings section', () => {
    expect(COMMERCIAL_SETTINGS).toEqual([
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
    ]);
  });

  it('the Templates settings section is ready', () => {
    const section = COMMERCIAL_SETTINGS.find((s) => s.id === 'commercial.templates');
    expect(section?.ready).toBe(true);
    expect(section?.href).toBe('/settings/documents/templates');
    const contractTab = COMMERCIAL_NAV_TABS.find((t) => t.id === 'commercial.contracts.templates');
    expect(contractTab?.ready).toBe(true);
  });

  it('declares no quick action and the contract Inbox type', () => {
    expect(COMMERCIAL_QUICK_ACTIONS).toHaveLength(0);
    expect(COMMERCIAL_INBOX_TYPES).toEqual([
      { documentType: 'contract_version', label: 'Contract', chip: 'Contracts' },
    ]);
  });
});
