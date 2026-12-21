import {
  ATTENDANCE_CORRECTION_KINDS as DB_KINDS,
  ATTENDANCE_CORRECTION_STATUSES as DB_STATUSES,
  ATTENDANCE_PERIOD_STATUSES as DB_PERIOD_STATUSES,
} from '@bos/db';
import {
  ATTENDANCE_CORRECTION_KINDS,
  ATTENDANCE_CORRECTION_STATUSES,
  ATTENDANCE_PERIOD_STATUSES,
} from '@bos/contracts';
import { describe, expect, it } from 'vitest';

describe('attendance period and correction enums', () => {
  it('R1 the db and contracts attendance period arrays are equal', () => {
    expect(DB_PERIOD_STATUSES).toEqual(ATTENDANCE_PERIOD_STATUSES);
    expect(DB_KINDS).toEqual(ATTENDANCE_CORRECTION_KINDS);
    expect(DB_STATUSES).toEqual(ATTENDANCE_CORRECTION_STATUSES);
  });
});
