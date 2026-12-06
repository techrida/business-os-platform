import { BadRequestException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';

import { assertRange, bsYearOf, normalizeWeekendDays, previousDay } from './work-calendar.rules';

describe('work calendar rules', () => {
  it('ranges, BS years and weekend days are checked', () => {
    expect(() => assertRange('2026-01-01', '2027-02-04')).not.toThrow();
    expect(() => assertRange('2026-01-01', '2027-02-05')).toThrow(BadRequestException);
    expect(() => assertRange('2026-12-08', '2026-12-07')).toThrow(BadRequestException);
    expect(bsYearOf('2026-12-05')).toBe(2083);
    expect(() => bsYearOf('1900-01-01')).toThrow(BadRequestException);
    expect(normalizeWeekendDays({ weekendDays: [6, 6, 7], halfDays: [] })).toEqual({
      weekendDays: [6, 7],
      halfDays: [],
    });
    expect(() => normalizeWeekendDays({ weekendDays: [6], halfDays: [6] })).toThrow(
      BadRequestException,
    );
    expect(previousDay('2026-03-01')).toBe('2026-02-28');
  });
});
