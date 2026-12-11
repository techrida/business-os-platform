// Pure rules of the executive tiles (unit C05): month windows and the zero line of an empty tile.
// Run: pnpm --filter @bos/api exec vitest run src/modules/reports/reports-c05.rules.test.ts
import { describe, expect, it } from 'vitest';

import { monthStart, monthsBack, zeroIfEmpty } from './reports.rules';

describe('tile month windows', () => {
  it('month windows carry the year', () => {
    expect(monthsBack('2026-11-17', 11)).toBe('2025-12-01');
    expect(monthsBack('2026-01-31', 1)).toBe('2025-12-01');
    expect(monthStart('2026-11-17')).toBe('2026-11-01');
  });

  it('an empty tile shows one zero', () => {
    expect(zeroIfEmpty([])).toEqual([{ currency: null, value: '0' }]);
    const values = [{ currency: 'NPR' as const, value: '100.00' }];
    expect(zeroIfEmpty(values)).toBe(values);
  });
});
