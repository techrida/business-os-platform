// Dated manager rows of an employee (P7 unit H03; US-501): functional and project managers, each from a date. The
// database refuses overlapping rows and a functional row that closes a loop in the reporting line.
import type {
  CreateManagerAssignmentBody,
  EndAssignmentBody,
  ManagerAssignmentDto,
} from '@bos/contracts';
import { employeeManagerAssignments, employees, projects, scoped } from '@bos/db';
import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { and, asc, desc, eq } from 'drizzle-orm';

import { can } from '../../../platform/authz/can';
import { DB, type Db } from '../../../platform/db/db.module';
import { updateVersioned, withIdempotency } from '../../../platform/db/idempotency';
import { withTx, type DbTransaction, type TxOptions, type TxScope } from '../../../platform/db/tx';
import { EmployeesCaller } from '../employees.caller';
import type { Principal } from '../../../platform/authz/principal';
import { employeeResource } from '../employees.rules';
import { EmployeesService } from '../employees.service';
import { employeeRefFor } from './employee-ref';
import { exitedEmployee } from './position-assignments.service';
import { mapStructureDbError } from './structure.errors';

const READ_TX: TxOptions = { audit: 'lazy' };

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
        if (emp === null || !can(principal, 'employee.read', employeeResource(emp)).allowed)
          throw employeeNotFound();
        const t = employeeManagerAssignments;
        const rows = await tx
          .select()
          .from(t)
          .where(scoped(scope).where(t, eq(t.employeeId, employeeId)))
          .orderBy(asc(t.kind), desc(t.effectiveFrom));
        const items: ManagerAssignmentDto[] = [];
        for (const row of rows) items.push(await this.toManagerDto(tx, scope, row, principal));
        return items;
      },
      READ_TX,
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

  private async toManagerDto(
    tx: DbTransaction,
    scope: TxScope,
    row: ManagerRow,
    viewer: Principal,
  ): Promise<ManagerAssignmentDto> {
    const [m] = await tx
      .select({
        id: employees.id,
        employeeNo: employees.employeeNo,
        legalName: employees.legalName,
        preferredName: employees.preferredName,
        userId: employees.userId,
      })
      .from(employees)
      .where(scoped(scope).where(employees, eq(employees.id, row.managerEmployeeId)));
    const manager = m
      ? employeeRefFor(viewer, scope, m)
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
