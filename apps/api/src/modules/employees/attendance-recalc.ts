// The attendance recalculation queue (P7 unit H02): People writes that change what a day's attendance should say
// add (employee, day) rows here, inside their own transaction; the attendance unit drains it. An existing
// (employee, day) keeps its first reason.
import { attendanceRecalcQueue } from '@bos/db';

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
export async function enqueueAttendanceRecalc(
  tx: DbTransaction,
  scope: TxScope,
  rows: readonly { employeeId: string; workDate: string }[],
  reason: AttendanceRecalcReason,
): Promise<number> {
  if (rows.length === 0) return 0;
  const q = attendanceRecalcQueue;
  const added = await tx
    .insert(q)
    .values(
      rows.map(({ employeeId, workDate }) => ({
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
        employeeId,
        workDate,
        reason,
      })),
    )
    .onConflictDoNothing({ target: [q.tenantId, q.organizationId, q.employeeId, q.workDate] })
    .returning({ id: q.id });
  return added.length;
}
