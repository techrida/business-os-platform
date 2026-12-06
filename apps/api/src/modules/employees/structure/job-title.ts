// The job title copy (P7 unit H03; lane design "Which side is the truth"): user_entities.job_title follows the
// primary position in force. A write that changes today's primary position copies it in the same transaction; a
// row that starts later is copied by the people.daily step on its day. A person with no position keeps the title
// set by hand in Settings > Departments, and ending a position does not clear it.
import { employeePositionAssignments, employees, positions, scoped, userEntities } from '@bos/db';
import { and, eq, gte, isNull, lte, ne, or, sql } from 'drizzle-orm';

import type { DbTransaction, TxScope } from '../../../platform/db/tx';
import type { PeopleDailyStep } from '../people-daily.service';

/** Writes user_entities.job_title from the primary position in force on `day`; leaves it alone when there is none. Returns 1 when it wrote. */
export async function syncJobTitle(
  tx: DbTransaction,
  scope: TxScope,
  employeeId: string,
  day: string,
): Promise<number> {
  const [employee] = await tx
    .select({ userId: employees.userId })
    .from(employees)
    // Only the live record speaks for the login: after a rehire the exited record keeps the same user_id.
    .where(
      scoped(scope).where(
        employees,
        and(eq(employees.id, employeeId), ne(employees.status, 'exited')),
      ),
    );
  const userId = employee?.userId ?? null;
  if (userId === null) return 0;

  const a = employeePositionAssignments;
  const [primary] = await tx
    .select({ title: positions.title })
    .from(a)
    .innerJoin(
      positions,
      and(
        eq(positions.tenantId, a.tenantId),
        eq(positions.organizationId, a.organizationId),
        eq(positions.id, a.positionId),
      ),
    )
    .where(
      scoped(scope).where(
        a,
        and(
          eq(a.employeeId, employeeId),
          eq(a.isPrimary, true),
          lte(a.effectiveFrom, day),
          or(isNull(a.effectiveTo), gte(a.effectiveTo, day)),
        ),
      ),
    )
    .limit(1);
  if (!primary) return 0;

  const written = await tx
    .update(userEntities)
    .set({ jobTitle: primary.title })
    .where(
      and(
        eq(userEntities.tenantId, scope.tenantId),
        eq(userEntities.organizationId, scope.organizationId),
        eq(userEntities.userId, userId),
        sql`${userEntities.jobTitle} IS DISTINCT FROM ${primary.title}`,
      ),
    )
    .returning({ id: userEntities.id });
  return written.length;
}

/** The people.daily step 'employees.job_title' (order 20): rows whose primary position starts on `day`. */
export function employeeJobTitleStep(): PeopleDailyStep {
  return {
    key: 'employees.job_title',
    order: 20,
    run: async (tx, scope, day) => {
      const a = employeePositionAssignments;
      const starting = await tx
        .selectDistinct({ employeeId: a.employeeId })
        .from(a)
        .where(scoped(scope).where(a, and(eq(a.isPrimary, true), eq(a.effectiveFrom, day))));
      let count = 0;
      for (const { employeeId } of starting)
        count += await syncJobTitle(tx, scope, employeeId, day);
      return count;
    },
  };
}
