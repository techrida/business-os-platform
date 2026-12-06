import { describe, expect, it } from 'vitest';

import type { HolidayInput, WeekendRule } from './types.js';
import { classifyDay, countWorkingDays } from './working-days.js';

// 2026-12-05 is a Saturday (ISO 6); 2026-12-07 is a Monday.
const saturday: WeekendRule = { effectiveFrom: '2000-01-01', effectiveTo: null, weekendDays: [6], halfDays: [] };
const week = { from: '2026-12-06', to: '2026-12-12', fromPart: 'full', toPart: 'full', countNonWorkingDays: false } as const;
const holiday = (date: string, name: string, extra: Partial<HolidayInput> = {}): HolidayInput => ({
  date,
  name,
  audience: 'all',
  halfDay: false,
  ...extra,
});

describe('countWorkingDays', () => {
  it('a Saturday weekend skips the Saturday of a week', () => {
    const result = countWorkingDays({ ...week, rules: [saturday], holidays: [], gender: null });
    expect(result).toEqual({ days: '6.00', skipped: [{ date: '2026-12-12', kind: 'weekend', name: null }] });
  });
});
