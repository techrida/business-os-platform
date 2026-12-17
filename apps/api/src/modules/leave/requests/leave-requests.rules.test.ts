import { describe, expect, it } from 'vitest';

import { countedPerDay, partsValid, spansOverlap, type LeaveSpan } from './leave-requests.rules.js';

const span = (
  startDate: string,
  endDate: string,
  startPart: LeaveSpan['startPart'] = 'full',
  endPart: LeaveSpan['endPart'] = 'full',
): LeaveSpan => ({ startDate, endDate, startPart, endPart });

describe('leave request rules', () => {
  it.each([
    ['same day full/full', span('2026-12-14', '2026-12-14'), true],
    ['same day first/first', span('2026-12-14', '2026-12-14', 'first_half', 'first_half'), true],
    ['same day first/second', span('2026-12-14', '2026-12-14', 'first_half', 'second_half'), false],
    ['two days second/first', span('2026-12-14', '2026-12-15', 'second_half', 'first_half'), true],
    ['two days first/full', span('2026-12-14', '2026-12-15', 'first_half', 'full'), false],
    ['two days full/second', span('2026-12-14', '2026-12-15', 'full', 'second_half'), false],
    ['end before start', span('2026-12-15', '2026-12-14'), false],
  ])('R2 parts follow the database rule: %s', (_name, value, expected) => {
    expect(partsValid(value)).toBe(expected);
  });

  it.each([
    [
      '14-15 full vs 15-16 full',
      span('2026-12-14', '2026-12-15'),
      span('2026-12-15', '2026-12-16'),
      true,
    ],
    [
      'first half vs second half',
      span('2026-12-14', '2026-12-14', 'first_half', 'first_half'),
      span('2026-12-14', '2026-12-14', 'second_half', 'second_half'),
      false,
    ],
    [
      'end first half vs next day second half',
      span('2026-12-14', '2026-12-15', 'full', 'first_half'),
      span('2026-12-15', '2026-12-15', 'second_half', 'second_half'),
      false,
    ],
    [
      'end first half vs next day first half',
      span('2026-12-14', '2026-12-15', 'full', 'first_half'),
      span('2026-12-15', '2026-12-15', 'first_half', 'first_half'),
      true,
    ],
    ['14 vs 16', span('2026-12-14', '2026-12-14'), span('2026-12-16', '2026-12-16'), false],
  ])('R3 spans overlap by half days: %s', (_name, a, b, expected) => {
    expect(spansOverlap(a, b)).toBe(expected);
  });

  it('R4 per-day counts follow the working-day rule', () => {
    const days = [
      { date: '2026-12-14', kind: 'workday' as const },
      { date: '2026-12-15', kind: 'half_day' as const },
      { date: '2026-12-19', kind: 'weekend' as const },
    ];
    const leaveSpan = span('2026-12-14', '2026-12-19', 'second_half', 'full');
    expect(countedPerDay(days, leaveSpan, false).map((day) => day.counted)).toEqual([
      '0.50',
      '0.50',
      '0.00',
    ]);
    expect(countedPerDay(days, leaveSpan, true).map((day) => day.counted)).toEqual([
      '0.50',
      '1.00',
      '1.00',
    ]);
  });
});
