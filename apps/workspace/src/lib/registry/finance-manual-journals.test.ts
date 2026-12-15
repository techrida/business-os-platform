import { describe, expect, it } from 'vitest';

import { FINANCE_INBOX_TYPES, FINANCE_NAV_TABS, FINANCE_QUICK_ACTIONS } from './finance';

describe('manual journal finance registry', () => {
  it('shows the Manual journals tab, inbox type and quick action', () => {
    expect(
      FINANCE_NAV_TABS.find((row) => row.id === 'finance.ledger.manual-journals'),
    ).toMatchObject({
      ready: true,
      href: '/accounting/manual-journals',
    });
    expect(FINANCE_INBOX_TYPES).toContainEqual({
      documentType: 'gl_manual_journal',
      label: 'Manual journal',
      chip: 'Ledger',
    });
    expect(FINANCE_QUICK_ACTIONS).toContainEqual({
      key: 'finance.new-manual-journal',
      label: 'New manual journal',
      href: '/accounting/manual-journals/new',
      icon: 'file-text',
      permission: 'gl.journal.prepare',
      order: 20,
    });
  });
});
