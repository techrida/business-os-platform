import type { RetentionDataClass, RetentionRunDto } from '@bos/contracts';

import { when } from '@/lib/kernel-format';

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
export function lastRunText(run: RetentionRunDto | null): string | null {
  if (run === null || run.outcome === 'not_set') return null;
  if (run.outcome === 'nothing_due') return 'Last run: nothing due';
  return `Last run: ${when(run.runDate, 'date')}, ${run.purgedCount} removed`;
}
