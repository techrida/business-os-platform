import { describe, expect, it } from 'vitest';

import {
  COMMERCIAL_INBOX_TYPES,
  COMMERCIAL_NAV,
  COMMERCIAL_NAV_TABS,
  COMMERCIAL_QUICK_ACTIONS,
  COMMERCIAL_SETTINGS,
} from './commercial';

describe('Commercial registry (C00)', () => {
  it('declares commercial nav, tabs, settings, and inbox permissions and readiness', () => {
    expect(COMMERCIAL_NAV.map((e) => [e.id, e.permission])).toEqual([
      ['commercial.contracts', 'contract.read'],
      ['commercial.reports', undefined],
    ]);
    expect(COMMERCIAL_NAV_TABS.map((t) => [t.id, t.permission, t.ready])).toEqual([
      ['commercial.contracts.all', 'contract.read', true],
      ['commercial.contracts.awaiting-signature', 'contract.read', false],
      ['commercial.contracts.templates', 'templates.manage', true],
      ['commercial.receivables.aging', 'ar.read', true],
      ['commercial.receivables.statements', 'ar.read', true],
      [
        'commercial.receivables.reminders',
        ['settings.finance.write', 'admin.settings.write'],
        true,
      ],
    ]);
    expect(COMMERCIAL_SETTINGS.map((s) => [s.id, s.permission, s.ready])).toEqual([
      ['commercial.templates', 'templates.manage', true],
    ]);
    expect(COMMERCIAL_QUICK_ACTIONS).toHaveLength(0);
    expect(COMMERCIAL_INBOX_TYPES.map((t) => t.documentType)).toEqual(['contract_version']);
  });
});
