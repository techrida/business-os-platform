import { describe, expect, it } from 'vitest';

import { FINANCE_SETTINGS } from './finance';

describe('posting rules setting', () => {
  it('is shown to Finance and accountants', () => {
    expect(FINANCE_SETTINGS.find((setting) => setting.id === 'posting-rules')).toMatchObject({
      ready: true,
      href: '/settings/posting-rules',
      permission: ['gl.rules.write', 'gl.account.read'],
    });
  });
});
