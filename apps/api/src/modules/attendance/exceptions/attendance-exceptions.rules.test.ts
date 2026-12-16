import { ATTENDANCE_EXCEPTION_KINDS } from '@bos/contracts';
import { bsMonthRange } from '@bos/locale';
import { BadRequestException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';

import {
  afterLockDetail,
  dayExceptionDetail,
  dayLink,
  kindsAsked,
  periodWindow,
  unmappedDetail,
} from './attendance-exceptions.rules';

describe('attendance exception rules', () => {
  it('R1 exception details and month windows', () => {
    expect(
      dayExceptionDetail('missing_checkout', {
        firstIn: new Date('2026-12-07T03:20:00Z'),
        lateMinutes: 0,
      }),
    ).toBe('Checked in at 09:05; no check-out.');
    expect(dayExceptionDetail('missing_checkout', { firstIn: null, lateMinutes: 0 })).toBe(
      'No check-out.',
    );
    expect(dayExceptionDetail('late_beyond_grace', { firstIn: null, lateMinutes: 25 })).toBe(
      'Late by 25 min.',
    );
    expect(dayExceptionDetail('absent_without_leave', { firstIn: null, lateMinutes: 0 })).toBe(
      'Absent on a working day with no leave.',
    );
    expect(dayExceptionDetail('photo_missing', { firstIn: null, lateMinutes: 0 })).toBe(
      'A web check-in has no photo.',
    );
    expect(dayLink('employee-id', '2082-07-01')).toBe(
      '/attendance/days/employee-id/2082-07-01',
    );

    expect(unmappedDetail({ deviceUserId: '99', deviceName: 'Front door', punches: 1 })).toBe(
      'Device user 99 on Front door: 1 punch with no employee.',
    );
    expect(afterLockDetail(2)).toBe('2 punches arrived after the period was locked.');
    expect(ATTENDANCE_EXCEPTION_KINDS).toEqual([
      'missing_checkout',
      'late_beyond_grace',
      'absent_without_leave',
      'unmapped_punches',
      'punch_after_lock',
      'photo_missing',
    ]);
    expect(kindsAsked(undefined)).toEqual(ATTENDANCE_EXCEPTION_KINDS);
    expect(kindsAsked(['photo_missing', 'missing_checkout'])).toEqual([
      'missing_checkout',
      'photo_missing',
    ]);

    const { start, end } = bsMonthRange(2082, 7);
    expect(periodWindow('2082-07')).toEqual({ bsYear: 2082, bsMonth: 7, start, end });

    let error: unknown;
    try {
      periodWindow('2200-01');
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(BadRequestException);
    expect((error as BadRequestException).getStatus()).toBe(400);
    expect((error as BadRequestException).getResponse()).toEqual({
      code: 'bad_request',
      message: 'This BS month is outside the calendar.',
    });
  });
});
