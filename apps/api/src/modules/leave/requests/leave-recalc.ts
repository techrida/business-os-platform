import type { LeaveCalendarSnapshot } from '@bos/contracts';

import type { DbTransaction, TxScope } from '../../../platform/db/tx';
import { enqueueAttendanceRecalc } from '../../employees/attendance-recalc';

export async function queueLeaveDays(
  tx: DbTransaction,
  scope: TxScope,
  employeeId: string,
  snapshot: LeaveCalendarSnapshot | null,
): Promise<void> {
  if (!snapshot) return;
  const days = snapshot.days
    .filter((day) => day.counted !== '0.00')
    .map((day) => ({ employeeId, workDate: day.date }));
  if (days.length) await enqueueAttendanceRecalc(tx, scope, days, 'leave');
}
