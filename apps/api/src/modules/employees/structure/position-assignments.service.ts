// Dated position rows of an employee (P7 unit H03; US-106). A row may start in the future; it is read by day, and
// the database refuses two overlapping primary rows. A change of today's primary position copies the job title.
import type {
  CreatePositionAssignmentBody,
  EndAssignmentBody,
  PositionAssignmentDto,
} from '@bos/contracts';
import { departments, employeePositionAssignments, positions, scoped } from '@bos/db';
import { kathmanduDateString } from '@bos/locale';
import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { and, desc, eq } from 'drizzle-orm';

import { can } from '../../../platform/authz/can';
import { DB, type Db } from '../../../platform/db/db.module';
import { updateVersioned, withIdempotency } from '../../../platform/db/idempotency';
import { READ_ONLY, withTx, type DbTransaction, type TxScope } from '../../../platform/db/tx';
import { EmployeesCaller } from '../employees.caller';
import { employeeReadRef } from '../employees.reach';
import { EmployeesService } from '../employees.service';
import { syncJobTitle } from './job-title';
import { mapStructureDbError } from './structure.errors';

type AssignmentRow = typeof employeePositionAssignments.$inferSelect;

const employeeNotFound = () =>
  new NotFoundException({ code: 'not_found', message: 'Employee not found' });
const assignmentNotFound = () =>
  new NotFoundException({ code: 'not_found', message: 'Assignment not found' });
export const exitedEmployee = () =>
  new ConflictException({
    code: 'employee_status_invalid',
    message: 'This employee cannot be moved from exited that way',
  });

@Injectable()
export class PositionAssignmentsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: EmployeesCaller,
    private readonly employees: EmployeesService,
  ) {}

  async list(employeeId: string): Promise<PositionAssignmentDto[]> {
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
        const a = employeePositionAssignments;
        const rows = await tx
          .select()
          .from(a)
          .where(scoped(scope).where(a, eq(a.employeeId, employeeId)))
          .orderBy(desc(a.effectiveFrom), desc(a.createdAt));
        const items: PositionAssignmentDto[] = [];
        for (const row of rows) items.push(await this.toAssignmentDto(tx, scope, row));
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
    body: CreatePositionAssignmentBody,
    idempotencyKey: string,
  ): Promise<PositionAssignmentDto> {
    const { scope, actor } = this.caller.current();
    try {
      return await withTx(this.db, scope, actor, async (tx) => {
        const done = await withIdempotency(
          tx,
          {
            command: 'employee.position.add',
            key: idempotencyKey,
            body: { employeeId, body, organizationId: scope.organizationId },
          },
          async () => {
            const emp = await this.employees.findRow(tx, scope, employeeId, true);
            if (emp === null) throw employeeNotFound();
            if (emp.status === 'exited') throw exitedEmployee();
            const [position] = await tx
              .select({ status: positions.status })
              .from(positions)
              .where(scoped(scope).where(positions, eq(positions.id, body.positionId)));
            if (!position)
              throw new NotFoundException({ code: 'not_found', message: 'Position not found' });
            if (position.status === 'retired')
              throw new ConflictException({
                code: 'conflict',
                message: 'This position is retired',
              });
            const [row] = await tx
              .insert(employeePositionAssignments)
              .values({
                tenantId: scope.tenantId,
                organizationId: scope.organizationId,
                employeeId,
                positionId: body.positionId,
                effectiveFrom: body.effectiveFrom,
                effectiveTo: body.effectiveTo ?? null,
                isPrimary: body.isPrimary,
                note: body.note ?? null,
                createdBy: actor.id,
              })
              .returning({ id: employeePositionAssignments.id });
            await syncJobTitle(tx, scope, employeeId, kathmanduDateString(new Date()));
            return { status: 201, response: { id: row!.id } };
          },
        );
        return await this.toAssignmentDto(
          tx,
          scope,
          await this.findAssignment(tx, scope, employeeId, done.response.id, false),
        );
      });
    } catch (error) {
      mapStructureDbError(error);
    }
  }

  /** Sets the end date. A position row has no end reason column, so `body.endReason` is not stored. */
  async end(
    employeeId: string,
    assignmentId: string,
    body: EndAssignmentBody,
  ): Promise<PositionAssignmentDto> {
    const { scope, actor } = this.caller.current();
    try {
      return await withTx(this.db, scope, actor, async (tx) => {
        await this.findAssignment(tx, scope, employeeId, assignmentId, true);
        const updated = await updateVersioned(
          tx,
          employeePositionAssignments,
          assignmentId,
          body.expectedVersion,
          { effectiveTo: body.effectiveTo, updatedAt: new Date() },
        );
        await syncJobTitle(tx, scope, employeeId, kathmanduDateString(new Date()));
        return await this.toAssignmentDto(tx, scope, updated);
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
  ): Promise<AssignmentRow> {
    const a = employeePositionAssignments;
    const query = tx
      .select()
      .from(a)
      .where(scoped(scope).where(a, and(eq(a.id, assignmentId), eq(a.employeeId, employeeId))));
    const [row] = lock ? await query.for('update') : await query;
    if (!row) throw assignmentNotFound();
    return row;
  }

  private async toAssignmentDto(
    tx: DbTransaction,
    scope: TxScope,
    row: AssignmentRow,
  ): Promise<PositionAssignmentDto> {
    const [names] = await tx
      .select({ positionTitle: positions.title, departmentName: departments.name })
      .from(positions)
      .innerJoin(
        departments,
        and(
          eq(departments.tenantId, positions.tenantId),
          eq(departments.organizationId, positions.organizationId),
          eq(departments.id, positions.departmentId),
        ),
      )
      .where(scoped(scope).where(positions, eq(positions.id, row.positionId)));
    return {
      id: row.id,
      employeeId: row.employeeId,
      positionId: row.positionId,
      effectiveFrom: row.effectiveFrom,
      effectiveTo: row.effectiveTo,
      isPrimary: row.isPrimary,
      note: row.note,
      createdBy: row.createdBy,
      version: row.version,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      positionTitle: names?.positionTitle ?? '',
      departmentName: names?.departmentName ?? '',
    };
  }
}
