import {
  ATTENDANCE_DAY_EXCEPTION_CODES as DB_EXCEPTION_CODES,
  ATTENDANCE_DAY_KINDS as DB_KINDS,
  ATTENDANCE_DAY_STATUSES as DB_STATUSES,
  ATTENDANCE_RECALC_REASONS as DB_REASONS,
} from '@bos/db';
import {
  ATTENDANCE_DAY_EXCEPTION_CODES,
  ATTENDANCE_DAY_KINDS,
  ATTENDANCE_DAY_STATUSES,
  ATTENDANCE_RECALC_REASONS,
} from '@bos/contracts';
import { describe, expect, it } from 'vitest';

import { DAY_EXCEPTION_ORDER } from '@bos/people-rules';
import { assertDaysRange, checkinLabel, employeeOfPunch } from './attendance-days.rules';

describe('attendance day rules', () => {
  it('R1 the db and contracts attendance arrays are equal', () => {
    expect(DB_KINDS).toEqual(ATTENDANCE_DAY_KINDS);
    expect(DB_STATUSES).toEqual(ATTENDANCE_DAY_STATUSES);
    expect(DB_EXCEPTION_CODES).toEqual(ATTENDANCE_DAY_EXCEPTION_CODES);
    expect(DB_REASONS).toEqual(ATTENDANCE_RECALC_REASONS);
    expect(DAY_EXCEPTION_ORDER).toEqual(ATTENDANCE_DAY_EXCEPTION_CODES);
  });

  it('R2 own device mapping wins; dates bound a mapping; labels hide coordinates', () => {
    const mappings = [
      {
        deviceId: 'DV',
        deviceUserId: '7',
        employeeId: 'E1',
        effectiveFrom: '2026-01-01',
        effectiveTo: null,
      },
      {
        deviceId: null,
        deviceUserId: '7',
        employeeId: 'E2',
        effectiveFrom: '2026-01-01',
        effectiveTo: null,
      },
      {
        deviceId: null,
        deviceUserId: '9',
        employeeId: 'E2',
        effectiveFrom: '2026-01-01',
        effectiveTo: '2026-11-30',
      },
    ];
    expect(
      employeeOfPunch({ deviceId: 'DV', deviceUserId: '7', day: '2026-12-07' }, mappings),
    ).toBe('E1');
    expect(
      employeeOfPunch({ deviceId: 'OTHER', deviceUserId: '7', day: '2026-12-07' }, mappings),
    ).toBe('E2');
    expect(
      employeeOfPunch({ deviceId: 'DV', deviceUserId: '9', day: '2026-12-07' }, mappings),
    ).toBeNull();
    expect(() => assertDaysRange('2026-12-01', '2027-02-01')).toThrow(
      'Choose a range of 62 days or fewer',
    );
    expect(checkinLabel({ workMode: 'field', locationStatus: 'captured' })).toBe(
      'Web check-in (field), location captured',
    );
  });
});
