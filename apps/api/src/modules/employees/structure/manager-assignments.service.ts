// Dated manager rows of an employee (P7 unit H03; US-501): functional and project managers, each from a date. The
// database refuses overlapping rows and a functional row that closes a loop in the reporting line.
import type {
  CreateManagerAssignmentBody,
  EndAssignmentBody,
  ManagerAssignmentDto,
} from '@bos/contracts';
import { employeeManagerAssignments, employees, projects, scoped } from '@bos/db';
import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { and, asc, desc, eq, inArray } from 'drizzle-orm';

import { can } from '../../../platform/authz/can';
import { DB, type Db } from '../../../platform/db/db.module';
import { updateVersioned, withIdempotency } from '../../../platform/db/idempotency';
import { READ_ONLY, withTx, type DbTransaction, type TxScope } from '../../../platform/db/tx';
import { EmployeesCaller } from '../employees.caller';
import type { Principal, ResourceRef } from '../../../platform/authz/principal';
import { employeeReadRef, employeeReadRefs } from '../employees.reach';
import { EmployeesService } from '../employees.service';
import { employeeRefFor, type EmployeeRefRow } from './employee-ref';
import { exitedEmployee } from './position-assignments.service';
import { mapStructureDbError } from './structure.errors';

type ManagerRow = typeof employeeManagerAssignments.$inferSelect;

const employeeNotFound = () =>
  new NotFoundException({ code: 'not_found', message: 'Employee not found' });

@Injectable()
export class ManagerAssignmentsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: EmployeesCaller,
    private readonly employees: EmployeesService,
  ) {}

  async list(employeeId: string): Promise<ManagerAssignmentDto[]> {
    const { scope, actor, principal } = this.caller.current();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const emp = await this.employees.findRow(tx, scope, employeeId, false);
        if (
          emp === null ||
          !can(principal, 'employee.read', await employeeReadRef(tx, scope, emp)).allowed
        )
          throw employeeNotFound();
        const t = employeeManagerAssignments;
        const rows = await tx
          .select()
          .from(t)
          .where(scoped(scope).where(t, eq(t.employeeId, employeeId)))
          .orderBy(asc(t.kind), desc(t.effectiveFrom));
        // One batch for the page's managers: each nested ref shows the number through the team reach and the login
        // id only on the legacy own/all ref (H04, chief ruling 7).
        const managerRows = await this.managerRowsFor(
          tx,
          scope,
          rows.map((r) => r.managerEmployeeId),
        );
        const refs = await employeeReadRefs(
          tx,
          scope,
          [...managerRows.values()].map((m) => ({
            id: m.id,
            tenantId: scope.tenantId,
            organizationId: scope.organizationId,
            userId: m.userId,
          })),
        );
        const items: ManagerAssignmentDto[] = [];
        for (const row of rows) {
          const loaded: { manager: EmployeeRefRow | null; ref?: ResourceRef } = {
            manager: managerRows.get(row.managerEmployeeId) ?? null,
          };
          const ref = refs.get(row.managerEmployeeId);
          if (ref !== undefined) loaded.ref = ref;
          items.push(await this.toManagerDto(tx, scope, row, principal, loaded));
        }
        const currentEmployee = await this.employees.findRow(tx, scope, employeeId, false);
        if (
          currentEmployee === null ||
          !can(principal, 'employee.read', await employeeReadRef(tx, scope, currentEmployee))
            .allowed
        )
          throw employeeNotFound();
        return items;
      },
      READ_ONLY,
    );
  }

  async add(
    employeeId: string,
    body: CreateManagerAssignmentBody,
    idempotencyKey: string,
  ): Promise<ManagerAssignmentDto> {
    if ((body.kind === 'project') !== (body.projectId != null))
      throw new BadRequestException({
        code: 'bad_request',
        message: 'A project row needs a project, a functional row none',
      });
    const { scope, actor, principal } = this.caller.current();
    try {
      return await withTx(this.db, scope, actor, async (tx) => {
        const done = await withIdempotency(
          tx,
          {
            command: 'employee.manager.add',
            key: idempotencyKey,
            body: { employeeId, body, organizationId: scope.organizationId },
          },
          async () => {
            const emp = await this.employees.findRow(tx, scope, employeeId, true);
            if (emp === null) throw employeeNotFound();
            if (emp.status === 'exited') throw exitedEmployee();
            const mgr = await this.employees.findRow(tx, scope, body.managerEmployeeId, false);
            if (mgr === null) throw employeeNotFound();
            if (mgr.status === 'exited') throw exitedEmployee();
            const projectId = body.projectId ?? null;
            if (projectId !== null) {
              const [project] = await tx
                .select({ id: projects.id })
                .from(projects)
                .where(scoped(scope).where(projects, eq(projects.id, projectId)));
              if (!project)
                throw new NotFoundException({ code: 'not_found', message: 'Project not found' });
            }
            // The guard trigger refuses a loop in the reporting line.
            const [row] = await tx
              .insert(employeeManagerAssignments)
              .values({
                tenantId: scope.tenantId,
                organizationId: scope.organizationId,
                employeeId,
                managerEmployeeId: body.managerEmployeeId,
                kind: body.kind,
                projectId,
                effectiveFrom: body.effectiveFrom,
                effectiveTo: body.effectiveTo ?? null,
                createdBy: actor.id,
              })
              .returning({ id: employeeManagerAssignments.id });
            return { status: 201, response: { id: row!.id } };
          },
        );
        return await this.toManagerDto(
          tx,
          scope,
          await this.findAssignment(tx, scope, employeeId, done.response.id, false),
          principal,
        );
      });
    } catch (error) {
      mapStructureDbError(error);
    }
  }

  async end(
    employeeId: string,
    assignmentId: string,
    body: EndAssignmentBody,
  ): Promise<ManagerAssignmentDto> {
    const { scope, actor, principal } = this.caller.current();
    try {
      return await withTx(this.db, scope, actor, async (tx) => {
        await this.findAssignment(tx, scope, employeeId, assignmentId, true);
        const updated = await updateVersioned(
          tx,
          employeeManagerAssignments,
          assignmentId,
          body.expectedVersion,
          {
            effectiveTo: body.effectiveTo,
            endReason: body.endReason ?? null,
            updatedAt: new Date(),
          },
        );
        return await this.toManagerDto(tx, scope, updated, principal);
      });
    } catch (error) {
      mapStructureDbError(error);
    }
  }

  private async findAssignment(
    tx: DbTransaction,
    scope: TxScope,
    employeeId: string,
    assignmentId: string,
    lock: boolean,
  ): Promise<ManagerRow> {
    const t = employeeManagerAssignments;
    const query = tx
      .select()
      .from(t)
      .where(scoped(scope).where(t, and(eq(t.id, assignmentId), eq(t.employeeId, employeeId))));
    const [row] = lock ? await query.for('update') : await query;
    if (!row) throw new NotFoundException({ code: 'not_found', message: 'Assignment not found' });
    return row;
  }

  /** The manager rows of a page of assignments, keyed by employee id (one query whatever the page size). */
  private async managerRowsFor(
    tx: DbTransaction,
    scope: TxScope,
    managerEmployeeIds: readonly string[],
  ): Promise<Map<string, EmployeeRefRow>> {
    const ids = [...new Set(managerEmployeeIds)];
    if (ids.length === 0) return new Map();
    const rows = await tx
      .select({
        id: employees.id,
        employeeNo: employees.employeeNo,
        legalName: employees.legalName,
        preferredName: employees.preferredName,
        userId: employees.userId,
      })
      .from(employees)
      .where(scoped(scope).where(employees, inArray(employees.id, ids)));
    return new Map(rows.map((m) => [m.id, m]));
  }

  private async toManagerDto(
    tx: DbTransaction,
    scope: TxScope,
    row: ManagerRow,
    viewer: Principal,
    loaded?: { manager: EmployeeRefRow | null; ref?: ResourceRef },
  ): Promise<ManagerAssignmentDto> {
    const managerRow =
      loaded === undefined
        ? ((await this.managerRowsFor(tx, scope, [row.managerEmployeeId])).get(
            row.managerEmployeeId,
          ) ?? null)
        : loaded.manager;
    const managerRef =
      loaded !== undefined
        ? loaded.ref
        : managerRow === null
          ? undefined
          : await employeeReadRef(tx, scope, {
              id: managerRow.id,
              tenantId: scope.tenantId,
              organizationId: scope.organizationId,
              userId: managerRow.userId,
            });
    const manager = managerRow
      ? employeeRefFor(viewer, scope, managerRow, managerRef)
      : { id: row.managerEmployeeId, employeeNo: '', displayName: '', userId: null };
    let projectName: string | null = null;
    if (row.projectId !== null) {
      const [p] = await tx
        .select({ name: projects.name })
        .from(projects)
        .where(scoped(scope).where(projects, eq(projects.id, row.projectId)));
      projectName = p?.name ?? null;
    }
    return {
      id: row.id,
      employeeId: row.employeeId,
      managerEmployeeId: row.managerEmployeeId,
      kind: row.kind,
      projectId: row.projectId,
      effectiveFrom: row.effectiveFrom,
      effectiveTo: row.effectiveTo,
      endReason: row.endReason,
      createdBy: row.createdBy,
      version: row.version,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      manager,
      projectName,
    };
  }
}
