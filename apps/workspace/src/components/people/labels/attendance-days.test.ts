import {
  ATTENDANCE_DAY_EXCEPTION_CODES,
  ATTENDANCE_DAY_KINDS,
  ATTENDANCE_DAY_STATUSES,
  ATTENDANCE_EXCEPTION_KINDS,
} from '@bos/contracts';
import { describe, expect, it } from 'vitest';

import {
  ATTENDANCE_DAY_EXCEPTION_CODE_LABELS,
  ATTENDANCE_DAY_KIND_LABELS,
  ATTENDANCE_DAY_STATUS_LABELS,
  ATTENDANCE_DAY_STATUS_SHORT,
  ATTENDANCE_DAY_STATUS_TONES,
  ATTENDANCE_EXCEPTION_KIND_LABELS,
} from './attendance-days';

function keys(record: object): string[] {
  return Object.keys(record).sort();
}

describe('Attendance day labels', () => {
  it('L1 every day status and exception kind has a label', () => {
    expect(keys(ATTENDANCE_DAY_STATUS_LABELS)).toEqual([...ATTENDANCE_DAY_STATUSES].sort());
    expect(keys(ATTENDANCE_DAY_STATUS_SHORT)).toEqual([...ATTENDANCE_DAY_STATUSES].sort());
    expect(keys(ATTENDANCE_DAY_STATUS_TONES)).toEqual([...ATTENDANCE_DAY_STATUSES].sort());
    expect(keys(ATTENDANCE_DAY_KIND_LABELS)).toEqual([...ATTENDANCE_DAY_KINDS].sort());
    expect(keys(ATTENDANCE_DAY_EXCEPTION_CODE_LABELS)).toEqual(
      [...ATTENDANCE_DAY_EXCEPTION_CODES].sort(),
    );
    expect(keys(ATTENDANCE_EXCEPTION_KIND_LABELS)).toEqual([...ATTENDANCE_EXCEPTION_KINDS].sort());
    expect(ATTENDANCE_DAY_STATUS_LABELS.on_leave).toBe('On leave');
    expect(ATTENDANCE_EXCEPTION_KIND_LABELS.punch_after_lock).toBe('Punches after lock');
  });
});
