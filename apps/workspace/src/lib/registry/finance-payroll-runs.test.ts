// Unit test of the Finance payroll run tab and Inbox row (P7 unit F30; test W2).
// Run with: pnpm --filter @bos/workspace exec vitest run src/lib/registry/finance-payroll-runs.test.ts
import { describe, expect, it } from 'vitest';

import { FINANCE_INBOX_TYPES, FINANCE_NAV_TABS } from './finance';

describe('Finance payroll runs registry (F30)', () => {
  it('W2 the payroll runs tab is ready and the inbox knows the run', () => {
    const tab = FINANCE_NAV_TABS.find((entry) => entry.id === 'finance.payroll.runs');
    expect(tab).toBeDefined();
    expect(tab).toMatchObject({ ready: true, href: '/payroll/runs' });
    const inbox = FINANCE_INBOX_TYPES.filter((entry) => entry.documentType === 'payroll_run');
    expect(inbox).toHaveLength(1);
    expect(inbox[0]).toEqual({
      documentType: 'payroll_run',
      label: 'Payroll run',
      chip: 'Payroll',
    });
  });
});
