import { describe, expect, it } from 'vitest';

import { SetupStatusDtoSchema } from './setup.js';

describe('SetupStatusDtoSchema', () => {
  it('setup status schema accepts the answer and refuses a relative link', () => {
    expect(
      SetupStatusDtoSchema.safeParse({
        done: false,
        steps: [{ key: 'tax-codes', label: 'Tax codes', href: '/settings/tax', done: true }],
      }).success,
    ).toBe(true);
    expect(
      SetupStatusDtoSchema.safeParse({
        done: false,
        steps: [
          { key: 'tax-codes', label: 'Tax codes', href: 'settings/tax', done: true },
        ],
      }).success,
    ).toBe(false);
  });
});
