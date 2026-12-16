import { describe, expect, it } from 'vitest';

import { FINANCE_INBOX_TYPES, FINANCE_NAV_TABS } from './finance';

describe('Finance bank reconciliation registry', () => {
  it('shows the Reconciliation tab and the Bank reconciliation inbox type', () => {
    expect(FINANCE_NAV_TABS.find((row) => row.id === 'finance.bank.reconciliations')).toMatchObject(
      {
        id: 'finance.bank.reconciliations',
        ready: true,
      },
    );
    expect(FINANCE_INBOX_TYPES).toContainEqual({
      documentType: 'bank_reconciliation',
      label: 'Bank reconciliation',
      chip: 'Bank',
    });
  });
});
