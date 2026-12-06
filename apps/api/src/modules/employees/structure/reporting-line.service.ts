// The reporting line (P7 unit H03; ledger names/people/api.md 5d): who decides for an employee on a day. The line
// manager is the functional manager in force with an active login, else the head of the employee's department
// (never the employee themselves), else nobody. Every method takes the caller's transaction, so the class has no
// constructor dependency and EmployeesService may inject it without a cycle.
import {
  departments,
  employeeManagerAssignments,
  employeePositionAssignments,
  employees,
  positions,
  scoped,
  userEntities,
  users,
} from '@bos/db';
import { Injectable } from '@nestjs/common';
import { and, asc, eq, gte, isNull, lte, ne, or } from 'drizzle-orm';

import type { DbTransaction, TxScope } from '../../../platform/db/tx';

export type LineManagerSource = 'manager' | 'department_head' | 'none';
export interface LineManager {
  /** Null exactly when source is 'none'. */
  userId: string | null;
  source: LineManagerSource;
  /** Set only when source is 'manager'. */
  managerEmployeeId: string | null;
}

const NONE: LineManager = { userId: null, source: 'none', managerEmployeeId: null };

/** A dated row in force on `day`; both ends count. */
const managerRowOn = (day: string) =>
  and(
    lte(employeeManagerAssignments.effectiveFrom, day),
    or(
      isNull(employeeManagerAssignments.effectiveTo),
      gte(employeeManagerAssignments.effectiveTo, day),
    ),
  );

@Injectable()
export class ReportingLineService {
  async lineManagerFor(
    tx: DbTransaction,
    scope: TxScope,
    employeeId: string,
    day: string,
  ): Promise<LineManager> {
    const mgr = await this.functionalManagerOf(tx, scope, employeeId, day);
    if (mgr !== null) {
      const userId = await this.activeUserOf(tx, scope, mgr);
      if (userId !== null) return { userId, source: 'manager', managerEmployeeId: mgr };
    }
    const dept = await this.departmentOf(tx, scope, employeeId, day);
    if (dept !== null) {
      const [own] = await tx
        .select({ userId: employees.userId })
        .from(employees)
        .where(scoped(scope).where(employees, eq(employees.id, employeeId)));
      const head = await this.headOf(tx, scope, dept, own?.userId ?? null);
      if (head !== null)
        return { userId: head, source: 'department_head', managerEmployeeId: null };
    }
    return NONE;
  }

  async lineManagerForUser(
    tx: DbTransaction,
    scope: TxScope,
    userId: string,
    day: string,
  ): Promise<LineManager> {
    const [row] = await tx
      .select({ id: employees.id })
      .from(employees)
      .where(
        scoped(scope).where(
          employees,
          and(eq(employees.userId, userId), ne(employees.status, 'exited')),
        ),
      )
      .limit(1);
    if (row) return this.lineManagerFor(tx, scope, row.id, day);

    const departmentId = await this.accessDepartmentOf(tx, scope, userId);
    if (departmentId !== null) {
      const head = await this.headOf(tx, scope, departmentId, userId);
      if (head !== null)
        return { userId: head, source: 'department_head', managerEmployeeId: null };
    }
    return NONE;
  }

  async functionalManagerOf(
    tx: DbTransaction,
    scope: TxScope,
    employeeId: string,
    day: string,
  ): Promise<string | null> {
    const t = employeeManagerAssignments;
    const [row] = await tx
      .select({ managerEmployeeId: t.managerEmployeeId })
      .from(t)
      .where(
        scoped(scope).where(
          t,
          and(eq(t.employeeId, employeeId), eq(t.kind, 'functional'), managerRowOn(day)),
        ),
      )
      .limit(1);
    return row?.managerEmployeeId ?? null;
  }

  async directReportsOf(
    tx: DbTransaction,
    scope: TxScope,
    managerEmployeeId: string,
    day: string,
  ): Promise<string[]> {
    const t = employeeManagerAssignments;
    const rows = await tx
      .select({ employeeId: t.employeeId })
      .from(t)
      .innerJoin(
        employees,
        and(
          eq(employees.tenantId, t.tenantId),
          eq(employees.organizationId, t.organizationId),
          eq(employees.id, t.employeeId),
        ),
      )
      .where(
        scoped(scope).where(
          t,
          and(
            eq(t.managerEmployeeId, managerEmployeeId),
            eq(t.kind, 'functional'),
            managerRowOn(day),
            ne(employees.status, 'exited'),
          ),
        ),
      )
      .orderBy(asc(t.employeeId));
    return rows.map((r) => r.employeeId);
  }

  /** The access department of a person with a login (lead default PPL-L30), else the primary position's. */
  async departmentOf(
    tx: DbTransaction,
    scope: TxScope,
    employeeId: string,
    day: string,
  ): Promise<string | null> {
    const [row] = await tx
      .select({ userId: employees.userId })
      .from(employees)
      .where(scoped(scope).where(employees, eq(employees.id, employeeId)));
    if (!row) return null;
    if (row.userId !== null) return this.accessDepartmentOf(tx, scope, row.userId);

    const a = employeePositionAssignments;
    const [primary] = await tx
      .select({ departmentId: positions.departmentId })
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
    return primary?.departmentId ?? null;
  }

  private async accessDepartmentOf(
    tx: DbTransaction,
    scope: TxScope,
    userId: string,
  ): Promise<string | null> {
    const [membership] = await tx
      .select({ departmentId: userEntities.departmentId })
      .from(userEntities)
      .where(
        and(
          eq(userEntities.tenantId, scope.tenantId),
          eq(userEntities.organizationId, scope.organizationId),
          eq(userEntities.userId, userId),
        ),
      );
    return membership?.departmentId ?? null;
  }

  /** The department's head with an active login, unless that is `exceptUserId`. */
  private async headOf(
    tx: DbTransaction,
    scope: TxScope,
    departmentId: string,
    exceptUserId: string | null,
  ): Promise<string | null> {
    const [row] = await tx
      .select({ headUserId: departments.headUserId })
      .from(departments)
      .innerJoin(
        users,
        and(eq(users.tenantId, departments.tenantId), eq(users.id, departments.headUserId)),
      )
      .where(
        scoped(scope).where(
          departments,
          and(eq(departments.id, departmentId), eq(users.status, 'active')),
        ),
      );
    const head = row?.headUserId ?? null;
    return head !== null && head !== exceptUserId ? head : null;
  }

  /** The employee's login when it is active (an invited or inactive login does not count). */
  private async activeUserOf(
    tx: DbTransaction,
    scope: TxScope,
    employeeId: string,
  ): Promise<string | null> {
    const [row] = await tx
      .select({ userId: employees.userId })
      .from(employees)
      .innerJoin(users, and(eq(users.tenantId, employees.tenantId), eq(users.id, employees.userId)))
      .where(
        scoped(scope).where(
          employees,
          and(eq(employees.id, employeeId), eq(users.status, 'active')),
        ),
      );
    return row?.userId ?? null;
  }
}
