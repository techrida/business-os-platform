import { describe, expect, it } from 'vitest';

import {
  calculateDay,
  kathmanduInstant,
  minutesBetween,
  punchWindow,
  shiftBounds,
} from './calc.js';
import { nextDay } from '../calendar/working-days.js';
import type { DayCalcInput, DayPunch, ShiftInput } from './types.js';

const D = '2026-12-07';
const S9: ShiftInput = {
  startTime: '09:00',
  endTime: '17:00',
  crossesMidnight: false,
  breakMinutes: 30,
  graceInMinutes: 10,
  graceOutMinutes: 10,
  fullDayMinutes: 450,
  halfDayMinutes: 225,
  overtimeAfterMinutes: 480,
};
const N22: ShiftInput = {
  startTime: '22:00',
  endTime: '06:00',
  crossesMidnight: true,
  breakMinutes: 30,
  graceInMinutes: 10,
  graceOutMinutes: 10,
  fullDayMinutes: 450,
  halfDayMinutes: 225,
  overtimeAfterMinutes: null,
};
const K = kathmanduInstant;
let punchNumber = 0;
const p = (
  at: string,
  direction: DayPunch['direction'] = null,
  source: DayPunch['source'] = 'device_punch',
): DayPunch => ({
  at,
  direction,
  source,
  id: `p${++punchNumber}`,
});
const base: DayCalcInput = {
  workDate: D,
  dayKind: 'workday',
  shift: S9,
  punches: [],
  leave: null,
  calendarPublished: true,
  photoMissing: false,
  now: K('2026-12-09', '12:00'),
};

describe('daily attendance calculation', () => {
  it('P1 punch windows: day shifts, night shifts and the morning after', () => {
    expect(punchWindow(D, S9, S9)).toEqual({ from: K(D, '00:00'), to: K('2026-12-08', '00:00') });
    expect(punchWindow(D, N22, S9)).toEqual({ from: K(D, '00:00'), to: K('2026-12-08', '08:00') });
    expect(punchWindow('2026-12-08', S9, N22)).toEqual({
      from: K('2026-12-08', '08:00'),
      to: K('2026-12-09', '00:00'),
    });
    expect(punchWindow('2026-12-08', N22, N22)).toEqual({
      from: K('2026-12-08', '08:00'),
      to: K('2026-12-09', '08:00'),
    });
    expect(punchWindow(D, null, null)).toEqual({
      from: K(D, '00:00'),
      to: K('2026-12-08', '00:00'),
    });
    expect(nextDay(D)).toBe('2026-12-08');
    expect(shiftBounds(D, N22)).toEqual({ start: K(D, '22:00'), end: K('2026-12-08', '06:00') });
    expect(minutesBetween(K(D, '10:00'), K(D, '09:00'))).toBe(0);
  });

  it('P2 on time inside the grace is present with no late minutes', () => {
    const result = calculateDay({ ...base, punches: [p(K(D, '09:05')), p(K(D, '17:40'))] });
    expect(result).toMatchObject({
      status: 'present',
      workedMinutes: 485,
      lateMinutes: 0,
      earlyMinutes: 0,
      overtimeMinutes: 5,
      exceptionCodes: [],
    });
  });

  it('P3 late past the grace counts in full; early past the grace counts', () => {
    const result = calculateDay({ ...base, punches: [p(K(D, '09:25')), p(K(D, '16:40'))] });
    expect(result).toMatchObject({
      status: 'half_day',
      workedMinutes: 405,
      lateMinutes: 25,
      earlyMinutes: 20,
      exceptionCodes: ['late_beyond_grace'],
    });
  });

  it('P4 break and overtime', () => {
    expect(calculateDay({ ...base, punches: [p(K(D, '08:55')), p(K(D, '18:30'))] })).toMatchObject({
      workedMinutes: 545,
      overtimeMinutes: 65,
    });
    expect(
      calculateDay({
        ...base,
        shift: { ...S9, overtimeAfterMinutes: null },
        punches: [p(K(D, '08:55')), p(K(D, '18:30'))],
      }).overtimeMinutes,
    ).toBe(0);
    expect(calculateDay({ ...base, punches: [p(K(D, '09:00')), p(K(D, '09:20'))] })).toMatchObject({
      workedMinutes: 20,
      status: 'absent',
      exceptionCodes: ['absent_without_leave'],
    });
  });

  it('P5 a night shift ends the next morning', () => {
    const result = calculateDay({
      ...base,
      shift: N22,
      punches: [p(K(D, '21:55')), p(K('2026-12-08', '06:05'))],
    });
    expect(result).toMatchObject({
      firstIn: K(D, '21:55'),
      lastOut: K('2026-12-08', '06:05'),
      workedMinutes: 460,
      status: 'present',
      lateMinutes: 0,
      earlyMinutes: 0,
    });
  });

  it('P6 holiday and weekend work', () => {
    expect(calculateDay({ ...base, dayKind: 'holiday' })).toMatchObject({
      status: 'holiday',
      exceptionCodes: [],
    });
    expect(
      calculateDay({ ...base, dayKind: 'weekend', punches: [p(K(D, '10:00')), p(K(D, '14:00'))] }),
    ).toMatchObject({ status: 'weekend', workedMinutes: 210, overtimeMinutes: 210 });
    expect(
      calculateDay({
        ...base,
        dayKind: 'weekend',
        shift: N22,
        punches: [p(K(D, '10:00')), p(K(D, '14:00'))],
      }).overtimeMinutes,
    ).toBe(0);
  });

  it('P7 a calendar half day needs half the minutes', () => {
    const result = calculateDay({
      ...base,
      dayKind: 'half_day',
      punches: [p(K(D, '09:00')), p(K(D, '13:30'))],
    });
    expect(result).toMatchObject({
      dayKind: 'workday',
      status: 'present',
      workedMinutes: 240,
      lateMinutes: 0,
      earlyMinutes: 0,
    });
  });

  it('P8 leave: full day, half day with work, half day without work', () => {
    expect(calculateDay({ ...base, leave: { requestId: 'L1', part: 'full' } })).toMatchObject({
      status: 'on_leave',
      exceptionCodes: [],
    });
    expect(
      calculateDay({
        ...base,
        leave: { requestId: 'L1', part: 'first_half' },
        punches: [p(K(D, '13:00')), p(K(D, '17:30'))],
      }),
    ).toMatchObject({ status: 'half_day', workedMinutes: 240, lateMinutes: 0 });
    expect(calculateDay({ ...base, leave: { requestId: 'L1', part: 'first_half' } })).toMatchObject(
      { status: 'absent', exceptionCodes: ['absent_without_leave'] },
    );
  });

  it('P9 device and web punches on one day; a correction wins', () => {
    const result = calculateDay({
      ...base,
      punches: [
        p(K(D, '09:02')),
        p(K(D, '09:04'), 'in', 'web_checkin'),
        p(K(D, '17:35'), 'out', 'web_checkin'),
        p(K(D, '17:36')),
      ],
    });
    expect(result.firstIn).toBe(K(D, '09:02'));
    expect(result.lastOut).toBe(K(D, '17:36'));
    expect(
      calculateDay({
        ...base,
        punches: [p(K(D, '09:02')), p(K(D, '17:36')), p(K(D, '08:58'), 'in', 'correction')],
      }).firstIn,
    ).toBe(K(D, '08:58'));
  });

  it('P10 a missing check-out becomes an exception only after the shift', () => {
    expect(
      calculateDay({ ...base, punches: [p(K(D, '09:00'))], now: K(D, '15:00') }),
    ).toMatchObject({ status: 'incomplete', exceptionCodes: [] });
    expect(
      calculateDay({ ...base, punches: [p(K(D, '09:00'))], now: K(D, '19:30') }),
    ).toMatchObject({ status: 'incomplete', exceptionCodes: ['missing_checkout'] });
    expect(
      calculateDay({
        ...base,
        shift: null,
        punches: [p(K(D, '09:00'))],
        now: K('2026-12-08', '00:00'),
      }).exceptionCodes,
    ).toEqual(['missing_checkout', 'no_shift']);
  });

  it('P11 no shift, unpublished calendar, photo missing, absence', () => {
    expect(
      calculateDay({ ...base, shift: null, punches: [p(K(D, '09:00')), p(K(D, '17:00'))] }),
    ).toMatchObject({ status: 'present', exceptionCodes: ['no_shift'] });
    expect(calculateDay({ ...base, calendarPublished: false })).toMatchObject({
      status: 'absent',
      exceptionCodes: ['absent_without_leave', 'calendar_unpublished'],
    });
    expect(
      calculateDay({ ...base, photoMissing: true, punches: [p(K(D, '09:00')), p(K(D, '17:40'))] }),
    ).toMatchObject({ status: 'present', exceptionCodes: ['photo_missing'] });
    expect(calculateDay(base)).toMatchObject({
      status: 'absent',
      exceptionCodes: ['absent_without_leave'],
    });
  });
});
