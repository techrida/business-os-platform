// R1 and R2: the pure rules of shifts (P7 unit H19). Plain vitest, no database.
// 2026-12-05 is a Saturday (ISO 6); 2026-12-06 a Sunday (ISO 7); 2026-12-07 a Monday (ISO 1).
import { type ShiftInput } from '@bos/contracts';
import { describe, expect, it } from 'vitest';

import {
  addDays,
  checkShift,
  daysFrom,
  isoWeekdayOf,
  minutesOf,
  normalizeWeekdays,
  toWallTime,
} from './shifts.rules';

const day = (name: string): ShiftInput => ({
  name,
  startTime: '09:00',
  endTime: '17:00',
  breakMinutes: 30,
  graceInMinutes: 10,
  graceOutMinutes: 10,
  fullDayMinutes: 450,
  halfDayMinutes: 225,
  overtimeAfterMinutes: null,
});

describe('shift rules', () => {
  it('R1 checkShift derives the midnight flag and refuses broken shifts', () => {
    expect(checkShift(day('A'))).toEqual({ crossesMidnight: false, error: null });
    expect(
      checkShift({
        ...day('N'),
        startTime: '22:00',
        endTime: '06:00',
        breakMinutes: 30,
        fullDayMinutes: 420,
        halfDayMinutes: 210,
      }),
    ).toEqual({ crossesMidnight: true, error: null });

    const refused: [string, ShiftInput][] = [
      [
        'A shift cannot start and end at the same time.',
        { ...day('x'), startTime: '09:00', endTime: '09:00' },
      ],
      ['The break must be shorter than the shift.', { ...day('x'), breakMinutes: 480 }],
      [
        'Grace for coming in late must be shorter than the shift.',
        { ...day('x'), graceInMinutes: 480 },
      ],
      [
        'Grace for leaving early must be shorter than the shift.',
        { ...day('x'), graceOutMinutes: 480 },
      ],
      ['A half day must be longer than 0 minutes.', { ...day('x'), halfDayMinutes: 0 }],
      [
        'A full day cannot be shorter than a half day.',
        { ...day('x'), fullDayMinutes: 200, halfDayMinutes: 225 },
      ],
      [
        'A full day cannot be longer than the shift without its break.',
        { ...day('x'), fullDayMinutes: 460 },
      ],
      ['Overtime can only start after a full day.', { ...day('x'), overtimeAfterMinutes: 400 }],
    ];
    for (const [message, input] of refused) {
      expect(checkShift(input).error, message).toBe(message);
    }
  });

  it('R2 day helpers count in AD days without a time zone', () => {
    expect(isoWeekdayOf('2026-12-05')).toBe(6);
    expect(isoWeekdayOf('2026-12-06')).toBe(7);
    expect(isoWeekdayOf('2026-12-07')).toBe(1);
    const days = daysFrom('2026-12-30', '2027-01-02');
    expect(days).toHaveLength(4);
    expect(days.at(-1)).toBe('2027-01-02');
    expect(daysFrom('2026-12-07', '2026-12-06')).toEqual([]);
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(normalizeWeekdays([5, 1, 5])).toEqual([1, 5]);
    expect(toWallTime('06:00:00')).toBe('06:00');
    expect(minutesOf('22:30')).toBe(1350);
  });
});
