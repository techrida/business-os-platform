// Loads the PeopleAuditReach of one caller (P7, H04): their own employee ids and their direct reports' today. Reads
// RLS tables, so it takes the caller's transaction (a bare db read returns no rows).
import { PEOPLE_TEAM_READ_PERMISSIONS, type Permission } from '@bos/contracts';
import { employeeManagerAssignments, employees, scoped } from '@bos/db';
import { kathmanduDateString } from '@bos/locale';
import { and, eq, gte, isNull, lte, ne, or } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';

import type { Principal } from '../authz/principal';
import type { DbTransaction } from '../db/db.module';
import type { TxScope } from '../db/tx';
import {
  needsPeopleAuditReach,
  NO_PEOPLE_AUDIT_REACH,
  type PeopleAuditReach,
} from './people-redaction';

/** The caller's own employee ids and today's functional direct reports (P7, H04, section 8g). */
export async function loadPeopleAuditReach(
  tx: DbTransaction,
  scope: TxScope,
  principal: Principal | undefined,
): Promise<PeopleAuditReach> {
  if (!needsPeopleAuditReach(principal)) return NO_PEOPLE_AUDIT_REACH;
  const p = principal!;

  const ownRows = await tx
    .select({ id: employees.id })
    .from(employees)
    .where(scoped(scope).where(employees, eq(employees.userId, p.userId)));
  const ownEmployeeIds = new Set(ownRows.map((r) => r.id));

  const teamNeeded = (PEOPLE_TEAM_READ_PERMISSIONS as readonly string[]).some((perm) => {
    const grant = p.grants.get(perm as Permission);
    return grant === 'own' || grant === 'department';
  });

  let teamEmployeeIds = new Set<string>();
  if (teamNeeded) {
    const day = kathmanduDateString(new Date());
    const mgr = alias(employees, 'reach_mgr');
    const rep = alias(employees, 'reach_rep');
    const a = employeeManagerAssignments;
    const teamRows = await tx
      .select({ employeeId: a.employeeId })
      .from(a)
      .innerJoin(
        mgr,
        and(
          eq(mgr.tenantId, a.tenantId),
          eq(mgr.organizationId, a.organizationId),
          eq(mgr.id, a.managerEmployeeId),
        ),
      )
      .innerJoin(
        rep,
        and(
          eq(rep.tenantId, a.tenantId),
          eq(rep.organizationId, a.organizationId),
          eq(rep.id, a.employeeId),
        ),
      )
      .where(
        and(
          eq(a.tenantId, scope.tenantId),
          eq(a.organizationId, scope.organizationId),
          eq(a.kind, 'functional'),
          lte(a.effectiveFrom, day),
          or(isNull(a.effectiveTo), gte(a.effectiveTo, day)),
          eq(mgr.userId, p.userId),
          ne(mgr.status, 'exited'),
          ne(rep.status, 'exited'),
        ),
      );
    teamEmployeeIds = new Set(teamRows.map((r) => r.employeeId));
  }

  return { ownEmployeeIds, teamEmployeeIds };
}
