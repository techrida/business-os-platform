// Recalculation requests of the shifts module (P7 unit H19). A separate file so shifts.service.ts and
// shift-assignments.service.ts share it without importing each other (a cycle breaks Nest's constructor metadata).
import { employees, scoped, type shiftAssignments } from '@bos/db';
import { ne } from 'drizzle-orm';

import { type DbTransaction } from '../../../platform/db/db.module';
import { type TxScope } from '../../../platform/db/tx';
import { enqueueAttendanceRecalc } from '../../employees/attendance-recalc';
import { addDays, daysFrom, SHIFTS_RECALC_LOOKBACK_DAYS } from './shifts.rules';

const RECALC_CHUNK = 5000;

type AssignmentRow = typeof shiftAssignments.$inferSelect;
type Dates = Pick<AssignmentRow, 'employeeId' | 'effectiveFrom' | 'effectiveTo'>;

/** The past days of one assignment, from the lookback floor up to today. */
function pastDays(range: Dates, today: string, floor: string): string[] {
  const from = range.effectiveFrom > floor ? range.effectiveFrom : floor;
  const end = range.effectiveTo ?? today;
  const to = end < today ? end : today;
  return daysFrom(from, to);
}

/** Queues (employee, day) for recalculation over the past part of an assignment, and of its previous dates on an edit. */
export async function queueRecalc(
  tx: DbTransaction,
  scope: TxScope,
  next: Dates,
  previous: Dates | null,
  today: string,
): Promise<number> {
  const floor = addDays(today, -SHIFTS_RECALC_LOOKBACK_DAYS);
  const days = new Set([
    ...pastDays(next, today, floor),
    ...(previous === null ? [] : pastDays(previous, today, floor)),
  ]);
  if (days.size === 0) return 0;

  let employeeIds: string[];
  if (next.employeeId !== null) {
    employeeIds = [next.employeeId];
    if (previous?.employeeId != null && previous.employeeId !== next.employeeId) {
      employeeIds.push(previous.employeeId);
    }
  } else {
    const rows = await tx
      .select({ id: employees.id })
      .from(employees)
      .where(scoped(scope).where(employees, ne(employees.status, 'exited')));
    employeeIds = rows.map((r) => r.id);
  }
  const pairs = employeeIds.flatMap((employeeId) =>
    [...days].map((workDate) => ({ employeeId, workDate })),
  );
  // Chunked: one statement holds at most 65,535 parameters.
  let added = 0;
  for (let i = 0; i < pairs.length; i += RECALC_CHUNK) {
    added += await enqueueAttendanceRecalc(tx, scope, pairs.slice(i, i + RECALC_CHUNK), 'shift');
  }
  return added;
}
