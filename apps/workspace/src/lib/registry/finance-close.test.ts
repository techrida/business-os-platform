import { describe, expect, it } from 'vitest';

import { FINANCE_NAV_TABS } from './finance';

describe('finance close checklist tab', () => {
  it('the close checklist tab is ready', () => {
    const row = FINANCE_NAV_TABS.find((tab) => tab.id === 'finance.close.checklist');
    expect(row).toMatchObject({ ready: true, href: '/accounting/close' });
  });
});
