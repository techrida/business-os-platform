import type { AttendancePunchSource } from '../days/attendance-day-inputs';
import type { DbTransaction, TxScope } from '../../../platform/db/tx';

/** H20's punch-source port, key 'correction': approved corrections of open periods (P7 H22). */
export function correctionPunchSource(): AttendancePunchSource {
  return {
    key: 'correction',
    async punchesFor(tx, scope, employeeId, from, to) {
      void tx;
      void scope;
      void employeeId;
      void from;
      void to;
      await Promise.resolve();
      throw new Error('not implemented');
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
  void tx;
  void scope;
  void employeeId;
  void date;
  await Promise.resolve();
  throw new Error('not implemented');
}
