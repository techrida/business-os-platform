import { employees, scoped } from '@bos/db';
import { inArray } from 'drizzle-orm';

import type { DbTransaction, TxScope } from '../../platform/db/tx';
import { displayNameOf } from '../employees/employees.rules';

export interface EmployeeRef {
  id: string;
  employeeNo: string;
  displayName: string;
  userId: string | null;
}

export async function loadEmployeeRefs(
  tx: DbTransaction,
  scope: TxScope,
  ids: readonly string[],
): Promise<Map<string, EmployeeRef>> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Map();
  const rows = await tx
    .select({
      id: employees.id,
      employeeNo: employees.employeeNo,
      legalName: employees.legalName,
      preferredName: employees.preferredName,
      userId: employees.userId,
    })
    .from(employees)
    .where(scoped(scope).where(employees, inArray(employees.id, unique)));
  return new Map(
    rows.map((row) => [
      row.id,
      {
        id: row.id,
        employeeNo: row.employeeNo,
        displayName: displayNameOf(row),
        userId: row.userId,
      },
    ]),
  );
}
