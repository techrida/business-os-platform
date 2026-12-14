import { leaveRequests, scoped } from '@bos/db';
import { toHundredths } from '@bos/people-rules';
import { and, eq, gte, inArray, lte } from 'drizzle-orm';

import type { DbTransaction, TxScope } from '../../../platform/db/tx';
import { LEAVE_PENDING } from './leave-requests.rules';

export async function pendingDaysByEmployeeType(
  tx: DbTransaction,
  scope: TxScope,
  employeeIds: readonly string[],
  from: string,
  to: string,
): Promise<Map<string, number>> {
  const result = new Map<string, number>();
  if (employeeIds.length === 0) return result;
  const rows = await tx
    .select({
      employeeId: leaveRequests.employeeId,
      leaveTypeId: leaveRequests.leaveTypeId,
      days: leaveRequests.daysCounted,
    })
    .from(leaveRequests)
    .where(
      scoped(scope).where(
        leaveRequests,
        and(
          inArray(leaveRequests.status, [...LEAVE_PENDING]),
          inArray(leaveRequests.employeeId, [...employeeIds]),
          gte(leaveRequests.startDate, from),
          lte(leaveRequests.startDate, to),
        ),
      ),
    );
  for (const row of rows) {
    const key = `${row.employeeId}:${row.leaveTypeId}`;
    result.set(key, (result.get(key) ?? 0) + toHundredths(row.days));
  }
  return result;
}
