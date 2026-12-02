import { expect, it } from 'vitest';
import { newestFirst, modeFor, requiredFor, conflictKind } from './model';
it('orders new entries first', () =>
  expect(
    newestFirst([{ createdAt: '2026-01-01' }, { createdAt: '2026-12-01' }])[0]?.createdAt,
  ).toBe('2026-12-01'));
it('distinguishes duplicate values from stale versions', () => {
  expect(conflictKind('The reference code already exists')).toBe('duplicate');
  expect(conflictKind('The catalog row has changed')).toBe('stale');
});
it('maps the requirement toggle to policy modes', () => {
  expect(['off', 'optional', 'required'].map(requiredFor)).toEqual([false, false, true]);
  expect([false, true].map(modeFor)).toEqual(['optional', 'required']);
});
