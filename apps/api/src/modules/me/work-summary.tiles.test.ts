// Pure helpers of the "My work" tasks and timesheets tiles (P7 unit H10, tests T1, T2).
// Run: pnpm --filter @bos/api exec vitest run src/modules/me/work-summary.tiles.test.ts
import { describe, expect, it } from 'vitest';

import { trimHours, weekStartOf } from './work-summary.tiles';

describe('work summary tile helpers (P7, H10)', () => {
  it('the week starts on the Sunday before or on the day', () => {
    expect(weekStartOf('2026-12-09')).toBe('2026-12-06');
    expect(weekStartOf('2026-12-06')).toBe('2026-12-06');
    expect(weekStartOf('2027-01-02')).toBe('2026-12-27');
  });

  it('hours lose trailing zeros', () => {
    expect(trimHours('12.50')).toBe('12.5');
    expect(trimHours('8.00')).toBe('8');
    expect(trimHours('0')).toBe('0');
    expect(trimHours('7.25')).toBe('7.25');
  });
});
