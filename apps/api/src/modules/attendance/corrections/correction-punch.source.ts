import { attendanceCorrections, scoped } from '@bos/db';
import { and, asc, eq, gte, lt, ne, or } from 'drizzle-orm';

import type { DbTransaction, TxScope } from '../../../platform/db/tx';
import type { AttendancePunchRow, AttendancePunchSource } from '../days/attendance-day-inputs';

/** H20's punch-source port, key 'correction': approved corrections of open periods (P7 H22). */
export function correctionPunchSource(): AttendancePunchSource {
  return {
    key: 'correction',
    async punchesFor(tx, scope, employeeId, from, to) {
      const rows = await tx
        .select({
          id: attendanceCorrections.id,
          number: attendanceCorrections.number,
          requestedIn: attendanceCorrections.requestedIn,
          requestedOut: attendanceCorrections.requestedOut,
        })
        .from(attendanceCorrections)
        .where(
          scoped(scope).where(
            attendanceCorrections,
            and(
              eq(attendanceCorrections.employeeId, employeeId),
              eq(attendanceCorrections.status, 'approved'),
              eq(attendanceCorrections.lockedPeriod, false),
              or(
                and(
                  gte(attendanceCorrections.requestedIn, from),
                  lt(attendanceCorrections.requestedIn, to),
                ),
                and(
                  gte(attendanceCorrections.requestedOut, from),
                  lt(attendanceCorrections.requestedOut, to),
                ),
              ),
            ),
          ),
        );
      const out: AttendancePunchRow[] = [];
      for (const row of rows) {
        if (
          row.requestedIn !== null &&
          row.requestedIn.getTime() >= from.getTime() &&
          row.requestedIn.getTime() < to.getTime()
        ) {
          out.push({
            source: 'correction',
            id: row.id,
            at: row.requestedIn.toISOString(),
            direction: 'in',
            label: `Correction ${row.number}`,
            photoMissing: false,
          });
        }
        if (
          row.requestedOut !== null &&
          row.requestedOut.getTime() >= from.getTime() &&
          row.requestedOut.getTime() < to.getTime()
        ) {
          out.push({
            source: 'correction',
            id: row.id,
            at: row.requestedOut.toISOString(),
            direction: 'out',
            label: `Correction ${row.number}`,
            photoMissing: false,
          });
        }
      }
      return out;
    },
  };
}

/** The corrections of one employee's day, for the day detail (H20 detail step 7). Cancelled ones are left out. */
export async function correctionRefsForDay(
  tx: DbTransaction,
  scope: TxScope,
  employeeId: string,
  date: string,
): Promise<{ id: string; number: string; status: string }[]> {
  return await tx
    .select({
      id: attendanceCorrections.id,
      number: attendanceCorrections.number,
      status: attendanceCorrections.status,
    })
    .from(attendanceCorrections)
    .where(
      scoped(scope).where(
        attendanceCorrections,
        and(
          eq(attendanceCorrections.employeeId, employeeId),
          eq(attendanceCorrections.workDate, date),
          ne(attendanceCorrections.status, 'cancelled'),
        ),
      ),
    )
    .orderBy(asc(attendanceCorrections.number));
}
