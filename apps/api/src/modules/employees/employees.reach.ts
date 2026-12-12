// The record reach of the People tables (P7, H04; ledger names/people/api.md section 5). Registered from this module
// file, not in record-reach.ts; employees.service.ts imports this file, so every caller of EmployeesService has it.
// Team reach (managerVia) is on employee.read only: a manager reads a direct report's employment record, read only,
// and never personal data, identifiers or bank details (parts/design-people.md "Who sees what").
import {
  employeeBankAccounts,
  employeeIdentifiers,
  employeeManagerAssignments,
  employeePositionAssignments,
  employees,
  positions,
} from '@bos/db';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';

import type { ResourceRef } from '../../platform/authz/principal';
import {
  defineRecordReach,
  loadReaders,
  loadRecordReaders,
} from '../../platform/authz/record-reach';
import type { DbTransaction } from '../../platform/db/db.module';
import type { TxScope } from '../../platform/db/tx';
import { employeeResource } from './employees.rules';

const ownerViaEmployee = (key: AnyPgColumn) => ({
  parent: employees,
  key,
  parentId: employees.id,
  parentOwner: employees.userId,
});

defineRecordReach(employees, {
  id: employees.id,
  owner: employees.userId,
  readPermission: 'employee.read',
  managerVia: { employeeKey: employees.id },
});
defineRecordReach(employeeIdentifiers, {
  id: employeeIdentifiers.id,
  ownerVia: ownerViaEmployee(employeeIdentifiers.employeeId),
});
defineRecordReach(employeeBankAccounts, {
  id: employeeBankAccounts.id,
  ownerVia: ownerViaEmployee(employeeBankAccounts.employeeId),
});
defineRecordReach(positions, { id: positions.id });
defineRecordReach(employeePositionAssignments, {
  id: employeePositionAssignments.id,
  ownerVia: ownerViaEmployee(employeePositionAssignments.employeeId),
});
defineRecordReach(employeeManagerAssignments, {
  id: employeeManagerAssignments.id,
  ownerVia: ownerViaEmployee(employeeManagerAssignments.employeeId),
});

type EmployeeKeyRow = {
  id: string;
  tenantId: string;
  organizationId: string;
  userId: string | null;
};

/** The employee's ref for a read check, with the managers who reach it today. */
export async function employeeReadRef(
  tx: DbTransaction,
  scope: TxScope,
  row: EmployeeKeyRow,
): Promise<ResourceRef> {
  const readers = await loadRecordReaders(tx, scope, employees, row.id);
  return employeeResource(row, readers);
}

/** The same for a page of employees: two queries whatever the page size. Key: employee id. */
export async function employeeReadRefs(
  tx: DbTransaction,
  scope: TxScope,
  rows: readonly EmployeeKeyRow[],
): Promise<ReadonlyMap<string, ResourceRef>> {
  const readers = await loadReaders(
    tx,
    scope,
    employees,
    rows.map((r) => r.id),
  );
  const refs = new Map<string, ResourceRef>();
  for (const row of rows) refs.set(row.id, employeeResource(row, readers.get(row.id)));
  return refs;
}
