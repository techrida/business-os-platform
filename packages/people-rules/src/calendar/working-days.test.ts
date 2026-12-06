import { describe, expect, it } from 'vitest';

import type { HolidayInput, WeekendRule } from './types.js';
import { classifyDay, countWorkingDays } from './working-days.js';

// 2026-12-05 is a Saturday (ISO 6); 2026-12-07 is a Monday.
const saturday: WeekendRule = {
  effectiveFrom: '2000-01-01',
  effectiveTo: null,
  weekendDays: [6],
  halfDays: [],
};
const week = {
  from: '2026-12-06',
  to: '2026-12-12',
  fromPart: 'full',
  toPart: 'full',
  countNonWorkingDays: false,
} as const;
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
    expect(result).toEqual({
      days: '6.00',
      skipped: [{ date: '2026-12-12', kind: 'weekend', name: null }],
    });
  });
  it('a holiday is skipped with its name and beats the weekend', () => {
    const holidays = [holiday('2026-12-08', 'Constitution Day'), holiday('2026-12-12', 'Test Day')];
    const result = countWorkingDays({ ...week, rules: [saturday], holidays, gender: null });
    expect(result.days).toBe('5.00');
    expect(result.skipped).toContainEqual({
      date: '2026-12-08',
      kind: 'holiday',
      name: 'Constitution Day',
    });
    expect(classifyDay('2026-12-12', [saturday], holidays, null)).toBe('holiday');
  });
  it("a women's holiday counts only for women", () => {
    const holidays = [holiday('2026-12-09', 'Women Day', { audience: 'female' })];
    const count = (gender: string | null) =>
      countWorkingDays({ ...week, rules: [saturday], holidays, gender }).days;
    expect([count('female'), count('male'), count(null)]).toEqual(['5.00', '6.00', '6.00']);
  });
  it('half days and half parts count as halves', () => {
    const fridayHalf: WeekendRule = { ...saturday, halfDays: [5] };
    const holidays = [holiday('2026-12-08', 'Half Holiday', { halfDay: true })];
    const result = countWorkingDays({
      from: '2026-12-07',
      to: '2026-12-11',
      fromPart: 'second_half',
      toPart: 'full',
      rules: [fridayHalf],
      holidays,
      gender: null,
      countNonWorkingDays: false,
    });
    expect(result.days).toBe('3.50');
    expect(result.skipped).toEqual([
      { date: '2026-12-08', kind: 'half_day', name: 'Half Holiday' },
      { date: '2026-12-11', kind: 'half_day', name: null },
    ]);
  });
  it('a one-day range uses its part', () => {
    const day = {
      from: '2026-12-07',
      to: '2026-12-07',
      rules: [saturday],
      holidays: [],
      gender: null,
      countNonWorkingDays: false,
    };
    expect(countWorkingDays({ ...day, fromPart: 'first_half', toPart: 'full' }).days).toBe('0.50');
    expect(countWorkingDays({ ...day, fromPart: 'full', toPart: 'second_half' }).days).toBe('0.50');
  });
  it('the rule in force on each day applies', () => {
    const rules: WeekendRule[] = [
      { effectiveFrom: '2000-01-01', effectiveTo: '2026-12-09', weekendDays: [6], halfDays: [] },
      { effectiveFrom: '2026-12-10', effectiveTo: null, weekendDays: [6, 7], halfDays: [] },
    ];
    const result = countWorkingDays({
      ...week,
      to: '2026-12-13',
      rules,
      holidays: [],
      gender: null,
    });
    expect(result.days).toBe('6.00');
    expect(result.skipped.map((d) => d.date)).toEqual(['2026-12-12', '2026-12-13']);
  });
  it('counting calendar days skips nothing; a reversed range throws', () => {
    expect(
      countWorkingDays({
        ...week,
        rules: [saturday],
        holidays: [],
        gender: null,
        countNonWorkingDays: true,
      }),
    ).toEqual({
      days: '7.00',
      skipped: [],
    });
    expect(() =>
      countWorkingDays({
        ...week,
        from: '2026-12-08',
        to: '2026-12-07',
        rules: [saturday],
        holidays: [],
        gender: null,
      }),
    ).toThrow(RangeError);
  });
});
