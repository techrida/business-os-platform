import type { RetentionDataClass, RetentionRunDto } from '@bos/contracts';

export const RETENTION_CLASS_LABELS: Readonly<Record<RetentionDataClass, string>> = {
  checkin_photo: 'Check-in photos',
  checkin_location: 'Check-in locations',
  raw_punches: 'Device punches',
  leave_evidence: 'Leave evidence',
  employee_file: 'Employee files',
  performance_reviews: 'Performance reviews',
};

export const RETENTION_NOT_SET = 'Retention not set';

/** "Last run: <date>, <n> removed", "Last run: nothing due", or null when there is no run or the class is not set. */
export function lastRunText(_run: RetentionRunDto | null): string | null {
  throw new Error('not implemented');
}
