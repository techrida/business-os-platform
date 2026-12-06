import { describe, expect, it } from 'vitest';

import { addDays, daysBetween } from './dates';

describe('home dates', () => {
  it('counts days and shifts dates across a month end', () => {
    expect(daysBetween('2026-12-05', '2026-12-09')).toBe(4);
    expect(daysBetween('2026-12-05', '2026-12-04')).toBe(-1);
    expect(addDays('2026-12-05', -30)).toBe('2026-11-05');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
  });
});
