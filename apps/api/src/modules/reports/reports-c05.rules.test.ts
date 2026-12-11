import { expect, it } from 'vitest';
import { monthStart, monthsBack, zeroIfEmpty } from './reports.rules';
it('month windows carry the year', () => {
  expect(monthsBack('2026-11-17', 11)).toBe('2025-12-01');
  expect(monthsBack('2026-01-31', 1)).toBe('2025-12-01');
  expect(monthStart('2026-11-17')).toBe('2026-11-01');
});
it('an empty tile shows one zero', () => {
  expect(zeroIfEmpty([])).toEqual([{ currency: null, value: '0' }]);
  const values = [{ currency: 'NPR' as const, value: '12.00' }];
  expect(zeroIfEmpty(values)).toEqual(values);
});
