import { describe, expect, it } from 'vitest';

import {
  ATTENDANCE_EXCEPTION_KINDS,
  ListAttendanceExceptionsQuerySchema,
} from './attendance-days.js';

describe('attendance exception contracts', () => {
  it('C1 exception query refuses bad months and kinds', () => {
    expect(ATTENDANCE_EXCEPTION_KINDS).toEqual([
      'missing_checkout',
      'late_beyond_grace',
      'absent_without_leave',
      'unmapped_punches',
      'punch_after_lock',
      'photo_missing',
    ]);

    expect(ListAttendanceExceptionsQuerySchema.safeParse({ period: '2082-04' }).success).toBe(true);
    expect(
      ListAttendanceExceptionsQuerySchema.safeParse({
        period: '2082-04',
        kind: 'late_beyond_grace',
      }),
    ).toMatchObject({ success: true, data: { kind: ['late_beyond_grace'] } });
    expect(
      ListAttendanceExceptionsQuerySchema.safeParse({
        period: '2082-04',
        kind: ['photo_missing', 'photo_missing'],
      }),
    ).toMatchObject({ success: true, data: { kind: ['photo_missing'] } });

    for (const input of [
      { period: '2082-13' },
      { period: '2082-4' },
      { period: '2082-04', kind: 'no_shift' },
      { period: '2082-04', extra: 1 },
    ]) {
      expect(
        ListAttendanceExceptionsQuerySchema.safeParse(input).success,
        JSON.stringify(input),
      ).toBe(false);
    }
  });
});
