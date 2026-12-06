// The one builder of a nested employee reference (P7 unit H03): every EmployeeRefDto a structure read returns goes
// through it.
import type { EmployeeRefDto } from '@bos/contracts';

import { can } from '../../../platform/authz/can';
import type { Principal } from '../../../platform/authz/principal';
import type { TxScope } from '../../../platform/db/tx';
import { displayNameOf, employeeResource } from '../employees.rules';

export interface EmployeeRefRow {
  id: string;
  employeeNo: string;
  legalName: string;
  preferredName: string | null;
  userId: string | null;
}

/**
 * The reference as `viewer` may see it. Lead default PPL-L34: the all-staff directory line is name, position,
 * department and manager; the employee number needs `employee.read`. Without that grant on the referenced employee,
 * `employeeNo` is '' and `userId` is null; `id` and `displayName` stay, so a chart can still link its nodes.
 */
export function employeeRefFor(
  viewer: Principal,
  scope: TxScope,
  row: EmployeeRefRow,
): EmployeeRefDto {
  const visible = can(
    viewer,
    'employee.read',
    employeeResource({ ...scope, userId: row.userId }),
  ).allowed;
  return {
    id: row.id,
    employeeNo: visible ? row.employeeNo : '',
    displayName: displayNameOf(row),
    userId: visible ? row.userId : null,
  };
}
