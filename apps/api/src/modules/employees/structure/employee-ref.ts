// The one builder of a nested employee reference (P7 unit H03): every EmployeeRefDto a structure read returns goes
// through it.
import type { EmployeeRefDto } from '@bos/contracts';

import { can } from '../../../platform/authz/can';
import type { Principal, ResourceRef } from '../../../platform/authz/principal';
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
 *
 * `ref` is the scoped read ref of the row when a caller has it (`employeeReadRef`/`employeeReadRefs`): the number
 * then also follows the team reach (H04), while the login id stays on the legacy own/all ref only, so a manager
 * admitted only as a direct report's manager reads the number and never the login id (chief ruling 7).
 */
export function employeeRefFor(
  viewer: Principal,
  scope: TxScope,
  row: EmployeeRefRow,
  ref?: ResourceRef,
): EmployeeRefDto {
  const legacy = can(
    viewer,
    'employee.read',
    employeeResource({ ...scope, userId: row.userId }),
  );
  const visible = ref === undefined ? legacy : can(viewer, 'employee.read', ref);
  return {
    id: row.id,
    employeeNo: visible.allowed ? row.employeeNo : '',
    displayName: displayNameOf(row),
    userId: legacy.allowed ? row.userId : null,
  };
}
