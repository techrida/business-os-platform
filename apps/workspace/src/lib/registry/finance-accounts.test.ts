import { expect, it } from 'vitest';

import { FINANCE_INBOX_TYPES, FINANCE_NAV, FINANCE_NAV_TABS } from './finance';

it('shows Ledger with the chart of accounts tab and the Chart change inbox type', () => {
  expect(FINANCE_NAV.find((entry) => entry.id === 'finance.ledger')?.phase).toBe('P7');
  expect(FINANCE_NAV_TABS.find((entry) => entry.id === 'finance.ledger.accounts')?.ready).toBe(
    true,
  );
  expect(FINANCE_INBOX_TYPES).toContainEqual({
    documentType: 'gl_config_change',
    label: 'Chart change',
    chip: 'Ledger',
  });
});
