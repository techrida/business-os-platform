// The dated lines of a recurring order (P7 C21): dates, the last-takes-the-rest split, labels and the renewal day.
// Run with: pnpm --filter @bos/api exec vitest run src/modules/sales-orders/recurrence/recurrence-lines.test.ts
import { addDaysToDay, toBs } from '@bos/locale';
import { describe, expect, it } from 'vitest';

import {
  generatePeriodLines,
  lastPeriodStartOf,
  periodLabel,
  renewalDueOn,
  splitLastTakesRest,
} from './recurrence-lines';

const base = {
  frequency: 'monthly',
  calendar: 'ad',
  billTiming: 'advance',
  periodAmount: '50000.00',
  termPeriods: 12,
  firstPeriodStart: '2026-01-15',
  renewalMode: 'notify',
  renewalNoticeDays: 30,
} as const;

/** The AD day of a BS day, found by walking AD days until `toBs` reads the wanted BS day. */
function adDayOfBs(year: number, month: number, day: number): string {
  let iso = `${year - 57}-04-01`;
  for (let i = 0; i < 800; i += 1) {
    const bs = toBs(new Date(`${iso}T12:00:00+05:45`));
    if (bs.year === year && bs.month === month && bs.day === day) return iso;
    iso = addDaysToDay(iso, 1);
  }
  throw new Error('no AD day for the BS day');
}

describe('recurrence lines', () => {
  it('P1 12 monthly AD periods billed in advance', () => {
    const lines = generatePeriodLines(base);
    expect(lines).toHaveLength(12);
    expect(lines[0]).toMatchObject({
      seq: 1,
      periodStart: '2026-01-15',
      periodEnd: '2026-02-14',
      plannedDate: '2026-01-15',
    });
    expect(lines[11]?.periodStart).toBe('2026-12-15');
  });

  it('P2 arrears bills the day after the period', () => {
    const lines = generatePeriodLines({ ...base, billTiming: 'arrears' });
    expect(lines[0]?.plannedDate).toBe('2026-02-15');
  });

  it('P3 quarterly BS periods start on BS month starts', () => {
    const lines = generatePeriodLines({
      ...base,
      frequency: 'quarterly',
      calendar: 'bs',
      termPeriods: 4,
      firstPeriodStart: adDayOfBs(2083, 4, 1),
    });
    const starts = lines.map((l) => toBs(new Date(`${l.periodStart}T12:00:00+05:45`)));
    expect(starts.map((s) => s.day)).toEqual([1, 1, 1, 1]);
    expect(starts.map((s) => s.month)).toEqual([4, 7, 10, 1]);
  });

  it('P4 the last line takes the remainder', () => {
    expect(splitLastTakesRest('100.00', 3)).toEqual(['33.33', '33.33', '33.34']);
    expect(splitLastTakesRest('678000.00', 12)).toEqual(Array(12).fill('56500.00'));
  });

  it('P5 split refuses an amount too small', () => {
    expect(() => splitLastTakesRest('0.02', 3)).toThrow('amount too small to split');
  });

  it('P6 labels show BS days for a BS recurrence', () => {
    const start = adDayOfBs(2083, 1, 1);
    expect(periodLabel(1, start, addDaysToDay(start, 30), 'bs')).toContain('BS');
    expect(periodLabel(1, '2026-06-15', '2026-07-14', 'ad')).toBe(
      'Period 1 (2026-06-15 to 2026-07-14)',
    );
  });

  it('P7 renewal due is notice days before the last period', () => {
    expect(lastPeriodStartOf(base)).toBe('2026-12-15');
    expect(renewalDueOn(base)).toBe('2026-11-15');
    expect(renewalDueOn({ ...base, renewalMode: 'none' })).toBeNull();
  });

  it('P8 a 31st start stays on the 31st where it can', () => {
    const lines = generatePeriodLines({ ...base, termPeriods: 3, firstPeriodStart: '2026-01-31' });
    expect(lines.map((l) => l.periodStart)).toEqual(['2026-01-31', '2026-02-28', '2026-03-31']);
  });
});
