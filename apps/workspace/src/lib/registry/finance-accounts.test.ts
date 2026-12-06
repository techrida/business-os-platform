// The Finance registry rows of the chart of accounts (P7 unit F04): Ledger ships with its Chart of accounts tab, and
// chart changes waiting for a second Finance person are listed in the Inbox under Ledger.
import { describe, expect, it } from 'vitest';

import { FINANCE_INBOX_TYPES, FINANCE_NAV, FINANCE_NAV_TABS } from './finance';

describe('chart of accounts in the registry', () => {
  it('shows Ledger with the chart of accounts tab and the Chart change inbox type', () => {
    expect(FINANCE_NAV.find((row) => row.id === 'finance.ledger')?.phase).toBe('P7');
    expect(FINANCE_NAV_TABS.find((row) => row.id === 'finance.ledger.accounts')?.ready).toBe(true);
    expect(FINANCE_INBOX_TYPES).toContainEqual({
      documentType: 'gl_config_change',
      label: 'Chart change',
      chip: 'Ledger',
    });
  });
});
