// The attendance recalculation queue (P7 unit H02): People writes that change what a day's attendance should say
// add (employee, day) rows here, inside their own transaction; the attendance unit drains it. An existing
// (employee, day) keeps its first reason.
import type { DbTransaction, TxScope } from '../../platform/db/tx';

export type AttendanceRecalcReason =
  | 'import'
  | 'mapping'
  | 'checkin'
  | 'correction'
  | 'leave'
  | 'shift'
  | 'calendar'
  | 'manual'
  | 'first_run';

/** Adds the rows not queued yet and returns how many were added. */
export function enqueueAttendanceRecalc(
  tx: DbTransaction,
  scope: TxScope,
  rows: readonly { employeeId: string; workDate: string }[],
  reason: AttendanceRecalcReason,
): Promise<number> {
  throw new Error('not implemented');
}
