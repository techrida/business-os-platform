import { describe, expect, it } from 'vitest';

import { FINANCE_SETTINGS } from './finance';

describe('stock valuation Finance setting', () => {
  it('W5 shows the stock valuation setting when its page ships', () => {
    expect(FINANCE_SETTINGS.find((row) => row.id === 'stock-valuation')).toMatchObject({
      ready: true,
      href: '/settings/stock-valuation',
      permission: 'gl.books.manage',
    });
  });
});
