import { describe, expect, it } from 'vitest';

import { FINANCE_INBOX_TYPES, FINANCE_NAV, FINANCE_NAV_TABS, FINANCE_SETTINGS } from './finance';

describe('finance registry (F05 periods)', () => {
  it('promotes Period close under P7 and marks periods and books-defaults ready', () => {
    expect(FINANCE_NAV.find((row) => row.id === 'finance.period-close')).toMatchObject({
      phase: 'P7',
      href: '/accounting/periods',
      permission: 'gl.period.close',
    });
    expect(FINANCE_NAV_TABS.find((row) => row.id === 'finance.close.periods')).toMatchObject({
      ready: true,
      href: '/accounting/periods',
    });
    expect(FINANCE_SETTINGS.find((row) => row.id === 'books-defaults')).toMatchObject({
      ready: true,
      href: '/settings/books-defaults',
      permission: 'gl.period.close',
    });
    expect(FINANCE_INBOX_TYPES).toContainEqual({
      documentType: 'gl_period_reopen',
      label: 'Period reopen',
      chip: 'Ledger',
    });
  });
});
