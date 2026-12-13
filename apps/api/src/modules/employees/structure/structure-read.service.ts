// Structure reads (P7 unit H03): the primary position and functional manager of employees on a day, the
// line-manager answer, the structure chart and the gaps list. It never writes: a department mismatch is shown, never
// applied (lead default PPL-L15). It does not inject EmployeesService (EmployeesService injects this class).
import {
  LINE_MANAGER_FACT,
  PEOPLE_GAP_KINDS,
  type EmployeeRefDto,
  type LineManagerDto,
  type PeopleGapDto,
  type PeopleGapKind,
  type PeopleGapsDto,
  type StructureDto,
  type StructureNodeDto,
  WorkflowSpecSchema,
} from '@bos/contracts';
import {
  departments,
  employeeManagerAssignments,
  employeePositionAssignments,
  employees,
  positions,
  scoped,
  userEntities,
  users,
  workflowDefinitions,
  workflowVersions,
} from '@bos/db';
import { kathmanduDateString } from '@bos/locale';
import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { and, asc, eq, gte, inArray, isNotNull, isNull, lte, ne, or } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';

import { can } from '../../../platform/authz/can';
import { DB, type Db } from '../../../platform/db/db.module';
import { READ_ONLY, withTx, type DbTransaction, type TxScope } from '../../../platform/db/tx';
import { EmployeesCaller } from '../employees.caller';
import type { Principal } from '../../../platform/authz/principal';
import { employeeReadRef, employeeReadRefs } from '../employees.reach';
import { displayNameOf, employeeResource } from '../employees.rules';
import { TIMESHEET_ENTRY_DOCUMENT_TYPE } from '../../access-settings/access-catalogue';
import { employeeRefFor } from './employee-ref';
import { ReportingLineService, type LineManager } from './reporting-line.service';

export interface EmployeeStructureSummary {
  positionTitle: string | null;
  positionDepartmentId: string | null;
  positionDepartmentName: string | null;
  manager: EmployeeRefDto | null;
}

const today = () => kathmanduDateString(new Date());

/** Historical line-manager login ids stay off team-only readers (H04, chief ruling 7). */
function visibleLineManagerUserId(
  viewer: Principal,
  scope: TxScope,
  subjectUserId: string | null,
  lm: LineManager,
): string | null {
  if (lm.userId === null) return null;
  const decision = can(viewer, 'employee.read', employeeResource({ ...scope, userId: lm.userId }));
  if (decision.allowed && decision.scope === 'all') return lm.userId;
  if (subjectUserId !== null && subjectUserId === viewer.userId) return lm.userId;
  if (lm.userId === viewer.userId) return lm.userId;
  return null;
}

@Injectable()
export class StructureReadService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: EmployeesCaller,
    private readonly line: ReportingLineService,
  ) {}

  // For EmployeesService and MyEmployeeController: the caller opens the transaction.

  async summariesFor(
    tx: DbTransaction,
    scope: TxScope,
    employeeIds: readonly string[],
    day: string,
    viewer: Principal,
  ): Promise<Map<string, EmployeeStructureSummary>> {
    const summaries = new Map<string, EmployeeStructureSummary>();
    if (employeeIds.length === 0) return summaries;
    const ids = [...employeeIds];

    const a = employeePositionAssignments;
    const primaries = await tx
      .select({
        employeeId: a.employeeId,
        title: positions.title,
        departmentId: positions.departmentId,
        departmentName: departments.name,
      })
      .from(a)
      .innerJoin(
        positions,
        and(
          eq(positions.tenantId, a.tenantId),
          eq(positions.organizationId, a.organizationId),
          eq(positions.id, a.positionId),
        ),
      )
      .innerJoin(
        departments,
        and(
          eq(departments.tenantId, positions.tenantId),
          eq(departments.organizationId, positions.organizationId),
          eq(departments.id, positions.departmentId),
        ),
      )
      .where(
        scoped(scope).where(
          a,
          and(
            inArray(a.employeeId, ids),
            eq(a.isPrimary, true),
            lte(a.effectiveFrom, day),
            or(isNull(a.effectiveTo), gte(a.effectiveTo, day)),
          ),
        ),
      );

    const t = employeeManagerAssignments;
    const mgr = alias(employees, 'mgr');
    const managers = await tx
      .select({
        employeeId: t.employeeId,
        id: mgr.id,
        employeeNo: mgr.employeeNo,
        legalName: mgr.legalName,
        preferredName: mgr.preferredName,
        userId: mgr.userId,
      })
      .from(t)
      .innerJoin(
        mgr,
        and(
          eq(mgr.tenantId, t.tenantId),
          eq(mgr.organizationId, t.organizationId),
          eq(mgr.id, t.managerEmployeeId),
        ),
      )
      .where(
        scoped(scope).where(
          t,
          and(
            inArray(t.employeeId, ids),
            eq(t.kind, 'functional'),
            lte(t.effectiveFrom, day),
            or(isNull(t.effectiveTo), gte(t.effectiveTo, day)),
          ),
        ),
      );

    const primaryOf = new Map(primaries.map((p) => [p.employeeId, p]));
    const managerOf = new Map(managers.map((m) => [m.employeeId, m]));
    // One batch for the page's managers: a direct report's number follows the team reach, its login id does not
    // (H04, chief ruling 7).
    const managerRefs = await employeeReadRefs(
      tx,
      scope,
      [...managerOf.values()].map((m) => ({
        id: m.id,
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
        userId: m.userId,
      })),
    );
    for (const id of ids) {
      const p = primaryOf.get(id);
      const m = managerOf.get(id);
      summaries.set(id, {
        positionTitle: p?.title ?? null,
        positionDepartmentId: p?.departmentId ?? null,
        positionDepartmentName: p?.departmentName ?? null,
        manager: m ? employeeRefFor(viewer, scope, m, managerRefs.get(m.id)) : null,
      });
    }
    return summaries;
  }

  async lineManagerDto(
    tx: DbTransaction,
    scope: TxScope,
    employeeId: string,
    day: string,
    viewer: Principal,
  ): Promise<LineManagerDto> {
    const lm = await this.line.lineManagerFor(tx, scope, employeeId, day);
    const [subject] = await tx
      .select({ userId: employees.userId })
      .from(employees)
      .where(scoped(scope).where(employees, eq(employees.id, employeeId)));
    const subjectUserId = subject?.userId ?? null;
    let manager: EmployeeRefDto | null = null;
    if (lm.source === 'manager' && lm.managerEmployeeId !== null) {
      const [row] = await tx
        .select(this.refColumns())
        .from(employees)
        .where(scoped(scope).where(employees, eq(employees.id, lm.managerEmployeeId)));
      if (row) {
        const ref = await employeeReadRef(tx, scope, {
          id: row.id,
          tenantId: scope.tenantId,
          organizationId: scope.organizationId,
          userId: row.userId,
        });
        manager = employeeRefFor(viewer, scope, row, ref);
      }
    } else if (lm.source === 'department_head' && lm.userId !== null) {
      const [row] = await tx
        .select(this.refColumns())
        .from(employees)
        .where(
          scoped(scope).where(
            employees,
            and(eq(employees.userId, lm.userId), ne(employees.status, 'exited')),
          ),
        )
        .limit(1);
      if (row) {
        const ref = await employeeReadRef(tx, scope, {
          id: row.id,
          tenantId: scope.tenantId,
          organizationId: scope.organizationId,
          userId: row.userId,
        });
        manager = employeeRefFor(viewer, scope, row, ref);
      }
    }
    return {
      userId: visibleLineManagerUserId(viewer, scope, subjectUserId, lm),
      source: lm.source,
      manager,
      on: day,
    };
  }

  // Routes.

  private async assertEmployeeReadable(
    tx: DbTransaction,
    scope: TxScope,
    principal: Principal,
    employeeId: string,
  ): Promise<void> {
    const [row] = await tx
      .select({
        id: employees.id,
        tenantId: employees.tenantId,
        organizationId: employees.organizationId,
        userId: employees.userId,
      })
      .from(employees)
      .where(scoped(scope).where(employees, eq(employees.id, employeeId)));
    if (!row || !can(principal, 'employee.read', await employeeReadRef(tx, scope, row)).allowed)
      throw new NotFoundException({ code: 'not_found', message: 'Employee not found' });
  }

  async lineManager(employeeId: string, on: string | undefined): Promise<LineManagerDto> {
    const { scope, actor, principal } = this.caller.current();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        await this.assertEmployeeReadable(tx, scope, principal, employeeId);
        const dto = await this.lineManagerDto(tx, scope, employeeId, on ?? today(), principal);
        await this.assertEmployeeReadable(tx, scope, principal, employeeId);
        return dto;
      },
      READ_ONLY,
    );
  }

  async structure(on: string | undefined): Promise<StructureDto> {
    const { scope, actor, principal } = this.caller.current();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const day = on ?? today();
        const people = await tx
          .select(this.refColumns())
          .from(employees)
          .where(scoped(scope).where(employees, eq(employees.status, 'active')))
          .orderBy(asc(employees.legalName), asc(employees.id));
        const summaries = await this.summariesFor(
          tx,
          scope,
          people.map((p) => p.id),
          day,
          principal,
        );

        const userIds = people.flatMap((p) => (p.userId === null ? [] : [p.userId]));
        const accessDepartment = new Map<string, string | null>();
        if (userIds.length > 0) {
          const rows = await tx
            .select({ userId: userEntities.userId, name: departments.name })
            .from(userEntities)
            .leftJoin(
              departments,
              and(
                eq(departments.tenantId, userEntities.tenantId),
                eq(departments.organizationId, userEntities.organizationId),
                eq(departments.id, userEntities.departmentId),
              ),
            )
            .where(
              and(
                eq(userEntities.tenantId, scope.tenantId),
                eq(userEntities.organizationId, scope.organizationId),
                inArray(userEntities.userId, userIds),
              ),
            );
          for (const r of rows) accessDepartment.set(r.userId, r.name);
        }

        const heads = new Set(
          (
            await tx
              .select({ headUserId: departments.headUserId })
              .from(departments)
              .where(
                scoped(scope).where(
                  departments,
                  and(eq(departments.status, 'active'), isNotNull(departments.headUserId)),
                ),
              )
          ).flatMap((d) => (d.headUserId === null ? [] : [d.headUserId])),
        );

        const nodes: StructureNodeDto[] = people.map((p) => {
          const s = summaries.get(p.id);
          return {
            employee: employeeRefFor(principal, scope, p),
            positionTitle: s?.positionTitle ?? null,
            departmentName:
              s?.positionDepartmentName ??
              (p.userId === null ? null : (accessDepartment.get(p.userId) ?? null)),
            isDepartmentHead: p.userId !== null && heads.has(p.userId),
            managerEmployeeId: s?.manager?.id ?? null,
          };
        });
        return { on: day, nodes };
      },
      READ_ONLY,
    );
  }

  async gaps(): Promise<PeopleGapsDto> {
    const { scope, actor, principal } = this.caller.current();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const day = today();
        const accessDept = alias(departments, 'access_dept');
        const rows = await tx
          .select({
            ...this.refColumns(),
            status: employees.status,
            recordComplete: employees.recordComplete,
            loginStatus: users.status,
            lockReason: users.lockReason,
            accessDepartmentId: userEntities.departmentId,
            accessDepartmentName: accessDept.name,
          })
          .from(employees)
          .leftJoin(
            users,
            and(eq(users.tenantId, employees.tenantId), eq(users.id, employees.userId)),
          )
          .leftJoin(
            userEntities,
            and(
              eq(userEntities.tenantId, employees.tenantId),
              eq(userEntities.organizationId, employees.organizationId),
              eq(userEntities.userId, employees.userId),
            ),
          )
          .leftJoin(
            accessDept,
            and(
              eq(accessDept.tenantId, userEntities.tenantId),
              eq(accessDept.organizationId, userEntities.organizationId),
              eq(accessDept.id, userEntities.departmentId),
            ),
          )
          .where(scoped(scope).where(employees));

        const live = rows.filter((r) => r.status !== 'exited');
        const summaries = await this.summariesFor(
          tx,
          scope,
          live.map((r) => r.id),
          day,
          principal,
        );
        const liveUsers = new Set(live.flatMap((r) => (r.userId === null ? [] : [r.userId])));

        type Row = (typeof rows)[number];
        const byName = (x: Row, y: Row) => {
          const nx = displayNameOf(x);
          const ny = displayNameOf(y);
          return nx < ny ? -1 : nx > ny ? 1 : x.id < y.id ? -1 : x.id > y.id ? 1 : 0;
        };
        const blocks: Record<PeopleGapKind, { rows: Row[]; detail: (r: Row) => string }> = {
          no_manager: {
            rows: live.filter((r) => summaries.get(r.id)?.manager == null),
            detail: () => `No functional manager on ${day}`,
          },
          no_position: {
            rows: live.filter((r) => summaries.get(r.id)?.positionTitle == null),
            detail: () => `No primary position on ${day}`,
          },
          incomplete_record: {
            rows: live.filter((r) => !r.recordComplete),
            detail: () => 'Some details of the record are missing',
          },
          department_mismatch: {
            rows: live.filter((r) => {
              const positionDept = summaries.get(r.id)?.positionDepartmentId ?? null;
              return (
                r.userId !== null && positionDept !== null && positionDept !== r.accessDepartmentId
              );
            }),
            detail: (r) =>
              `The position is in ${summaries.get(r.id)?.positionDepartmentName ?? ''}; access uses ${
                r.accessDepartmentName ?? 'no department'
              }`,
          },
          exited_with_login: {
            rows: rows.filter(
              (r) =>
                r.status === 'exited' &&
                r.loginStatus === 'active' &&
                r.userId !== null &&
                !liveUsers.has(r.userId),
            ),
            detail: () => 'The login is still active',
          },
          login_deactivated: {
            rows: live.filter((r) => r.loginStatus === 'inactive' && r.lockReason === null),
            detail: () => 'The login is deactivated',
          },
          // Not about a person: H08 adds its one entity-level row after the loop below.
          timesheet_route_edited: { rows: [], detail: () => '' },
        };

        const gaps: PeopleGapDto[] = [];
        for (const kind of PEOPLE_GAP_KINDS) {
          const block = blocks[kind];
          for (const r of [...block.rows].sort(byName))
            gaps.push({
              kind,
              employee: employeeRefFor(principal, scope, r),
              detail: block.detail(r),
            });
        }
        if (await this.timesheetRouteEdited(tx, scope))
          gaps.push({
            kind: 'timesheet_route_edited',
            employee: null,
            detail: 'The timesheet route was edited by hand',
          });
        return { gaps };
      },
      READ_ONLY,
    );
  }

  /**
   * True when stage 1 of the entity's current published timesheet route is not the reporting line (fact_user on
   * lineManagerUserId): the route was edited by hand (H08, migration 0415). A route with no current version, or one
   * that does not parse, is no gap; a change only to reasons, fallback roles or the SLA is none either.
   */
  private async timesheetRouteEdited(tx: DbTransaction, scope: TxScope): Promise<boolean> {
    const [row] = await tx
      .select({ spec: workflowVersions.spec, status: workflowVersions.status })
      .from(workflowDefinitions)
      .innerJoin(workflowVersions, eq(workflowVersions.id, workflowDefinitions.currentVersionId))
      .where(
        and(
          eq(workflowDefinitions.tenantId, scope.tenantId),
          eq(workflowDefinitions.organizationId, scope.organizationId),
          eq(workflowDefinitions.documentType, TIMESHEET_ENTRY_DOCUMENT_TYPE),
        ),
      )
      .limit(1);
    if (row === undefined || row.status !== 'published') return false;
    const parsed = WorkflowSpecSchema.safeParse(row.spec);
    if (!parsed.success) return false;
    const stage1 = parsed.data.steps.find((step) => step.id === 'line_manager');
    return stage1?.kind !== 'fact_user' || stage1.fact !== LINE_MANAGER_FACT;
  }

  private refColumns() {
    return {
      id: employees.id,
      employeeNo: employees.employeeNo,
      legalName: employees.legalName,
      preferredName: employees.preferredName,
      userId: employees.userId,
    };
  }
}
