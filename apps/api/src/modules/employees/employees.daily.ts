// The employee steps of the people.daily job (P7 unit H02): an exit takes effect the day after its date, and HR is
// told once about a record left incomplete for more than a week.
import { RoleKeySchema, type RoleKey } from '@bos/contracts';
import { employees, rolePermissions, scoped } from '@bos/db';
import { and, asc, eq, inArray, isNotNull, lt, ne, sql } from 'drizzle-orm';

import type { NotifyService } from '../../platform/notify/notify.service';
import { displayNameOf } from './employees.rules';
import type { PeopleDailyStep } from './people-daily.service';

/** Days a backfilled or new record may stay incomplete before HR is told. */
export const RECORD_INCOMPLETE_NOTICE_DAYS = 7;

/** Key 'employees.exit', order 10. */
export function employeeExitStep(): PeopleDailyStep {
  return {
    key: 'employees.exit',
    order: 10,
    run: async (tx, scope, day) => {
      const exited = await tx
        .update(employees)
        .set({
          status: 'exited',
          version: sql`${employees.version} + 1`,
          updatedAt: sql`now()`,
        })
        .where(
          scoped(scope).where(
            employees,
            and(
              inArray(employees.status, ['active', 'suspended']),
              isNotNull(employees.exitDate),
              lt(employees.exitDate, day),
            ),
          ),
        )
        .returning({ id: employees.id });
      return exited.length;
    },
  };
}

/** Key 'employees.record_incomplete', order 30. */
export function employeeRecordIncompleteStep(notify: NotifyService): PeopleDailyStep {
  return {
    key: 'employees.record_incomplete',
    order: 30,
    run: async (tx, scope, day) => {
      const rows = await tx
        .select({
          id: employees.id,
          legalName: employees.legalName,
          preferredName: employees.preferredName,
        })
        .from(employees)
        .where(
          scoped(scope).where(
            employees,
            and(
              eq(employees.recordComplete, false),
              ne(employees.status, 'exited'),
              sql`${employees.createdAt} < ((${day}::date - ${RECORD_INCOMPLETE_NOTICE_DAYS}::int)::timestamp AT TIME ZONE 'Asia/Kathmandu')`,
            ),
          ),
        )
        .orderBy(asc(employees.createdAt), asc(employees.id))
        .limit(200);
      if (rows.length === 0) return 0;

      const holders = await tx
        .selectDistinct({ roleKey: rolePermissions.roleKey })
        .from(rolePermissions)
        .where(
          and(
            eq(rolePermissions.tenantId, scope.tenantId),
            eq(rolePermissions.permission, 'employee.write'),
          ),
        );
      const roles = new Set<RoleKey>(['founder']);
      for (const { roleKey } of holders) {
        const parsed = RoleKeySchema.safeParse(roleKey);
        if (parsed.success) roles.add(parsed.data);
      }

      for (const row of rows) {
        const name = displayNameOf(row);
        const linkPath = `/people/${row.id}`;
        for (const role of roles)
          await notify.notifyRole(tx, role, {
            title: 'Employee record incomplete',
            body: `${name}'s employee record is missing details.`,
            link: linkPath,
            email: {
              template: 'people.record.incomplete',
              vars: { employeeName: name, linkPath },
            },
            dedupeKey: `people.record.incomplete:${row.id}`,
          });
      }
      return rows.length;
    },
  };
}

export { employeeJobTitleStep } from './structure/job-title';
