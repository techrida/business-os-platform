import { describe, expect, it } from 'vitest';

import {
  PLATFORM_NAV,
  PLATFORM_NAV_TABS,
  PLATFORM_QUICK_ACTIONS,
  PLATFORM_SETTINGS,
} from './platform';

describe('Platform registry (X-P10)', () => {
  it('declares the six Platform Settings sections, hidden until their pages exist', () => {
    expect(PLATFORM_SETTINGS).toEqual([
      {
        id: 'audit-log',
        label: 'Audit log',
        href: '/settings/audit',
        icon: 'shield-check',
        description: 'Who changed what, and when.',
        permission: 'audit.read',
        ready: true,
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
        ready: true,
        group: 'organisation',
        order: 70,
      },
      {
        id: 'outbound-messages',
        label: 'Messages to customers and vendors',
        href: '/settings/outbound-messages',
        icon: 'mail',
        description: 'What the system may send or show to customers and vendors on its own.',
        permission: 'admin.settings.write',
        ready: true,
        group: 'organisation',
        order: 80,
      },
      {
        id: 'cost-centres',
        label: 'Cost centres',
        href: '/settings/cost-centres',
        icon: 'layers',
        description: 'The cost centres purchase requests are charged to.',
        permission: 'admin.settings.write',
        ready: true,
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
        ready: true,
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
        ready: true,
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
        ready: true,
        group: 'integrations',
        order: 30,
      },
    ]);
    expect(PLATFORM_SETTINGS.filter((s) => s.ready).map((s) => s.id)).toEqual([
      'audit-log',
      'alerts',
      'outbound-messages',
      'cost-centres',
      'api-clients',
      'webhooks',
      'connections',
    ]);
  });

  it('adds no sidebar entry, tab or quick action yet', () => {
    expect(PLATFORM_NAV).toEqual([]);
    expect(PLATFORM_NAV_TABS).toEqual([]);
    expect(PLATFORM_QUICK_ACTIONS).toEqual([]);
  });
});
