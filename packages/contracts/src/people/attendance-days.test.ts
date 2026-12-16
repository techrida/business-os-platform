import { describe, expect, it } from 'vitest';

import {
  AttendanceDayDetailQuerySchema,
  AttendanceDaySourceSchema,
  ListAttendanceDaysQuerySchema,
  RecalculateAttendanceBodySchema,
} from './attendance-days.js';

describe('attendance day contracts', () => {
  it('C1 day contracts refuse bad ranges and extra keys', () => {
    expect(ListAttendanceDaysQuerySchema.safeParse({ from: '2026-12-01' }).success).toBe(false);
    expect(
      ListAttendanceDaysQuerySchema.safeParse({
        from: '2026-12-01',
        to: '2026-12-02',
        view: 'others',
      }).success,
    ).toBe(false);
    expect(
      RecalculateAttendanceBodySchema.safeParse({
        from: '2026-12-01',
        to: '2026-12-02',
        employeeIds: Array.from({ length: 501 }, () => '00000000-0000-4000-8000-000000000000'),
      }).success,
    ).toBe(false);
    expect(
      AttendanceDaySourceSchema.safeParse({
        kind: 'web_checkin',
        id: '00000000-0000-4000-8000-000000000000',
        at: null,
        direction: 'in',
        label: 'Web check-in',
        latitude: 27.7,
      }).success,
    ).toBe(false);
    expect(AttendanceDayDetailQuerySchema.safeParse({ date: '2026-12-07' }).success).toBe(true);
    expect(AttendanceDayDetailQuerySchema.safeParse({ date: '07-12-2026' }).success).toBe(false);
    expect(
      ListAttendanceDaysQuerySchema.safeParse({ from: '2026-12-01', to: '2026-12-02' }).success,
    ).toBe(true);
  });
});
