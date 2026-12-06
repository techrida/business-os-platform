// Shift assignments of the acting entity (P7 unit H19): who works which shift on which weekdays between which dates.
// employee_id NULL is the entity default. A saved assignment queues its past days for the attendance calculation.
import {
  type CreateShiftAssignmentBody,
  type ListShiftAssignmentsQuery,
  type ShiftAssignmentDto,
  type UpdateShiftAssignmentBody,
} from '@bos/contracts';
import { employees, scoped, shiftAssignments, shifts } from '@bos/db';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { and, desc, eq, type SQL, sql } from 'drizzle-orm';

import { DB, type Db, type DbTransaction } from '../../../platform/db/db.module';
import { updateVersioned } from '../../../platform/db/idempotency';
import { READ_ONLY, withTx, type TxScope } from '../../../platform/db/tx';
import { EmployeesService } from '../../employees/employees.service';
import { kathmanduDay } from '../../invoices/invoice-support';
import { AttendanceCaller } from '../attendance.caller';
import { queueRecalc } from './shift-recalc';
import { badRequest, normalizeWeekdays, notFound, shiftsDbError } from './shifts.rules';
import { SHIFTS_CLOCK, ShiftsService } from './shifts.service';

const END_BEFORE_START = 'The end date cannot be before the start date.';

interface AssignmentJoined {
  a: typeof shiftAssignments.$inferSelect;
  shiftName: string;
  e: {
    id: string | null;
    employeeNo: string | null;
    legalName: string | null;
    preferredName: string | null;
    userId: string | null;
  };
}

function toAssignmentDto({ a, shiftName, e }: AssignmentJoined): ShiftAssignmentDto {
  return {
    id: a.id,
    employeeId: a.employeeId,
    shiftId: a.shiftId,
    weekdays: a.weekdays,
    effectiveFrom: a.effectiveFrom,
    effectiveTo: a.effectiveTo,
    createdBy: a.createdBy,
    version: a.version,
    createdAt: a.createdAt.toISOString(),
    updatedAt: a.updatedAt.toISOString(),
    shiftName,
    employee:
      a.employeeId === null || e.id === null
        ? null
        : {
            id: e.id,
            employeeNo: e.employeeNo ?? '',
            displayName: e.preferredName?.trim() || (e.legalName ?? ''),
            userId: e.userId,
          },
  };
}

@Injectable()
export class ShiftAssignmentsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: AttendanceCaller,
    private readonly shifts: ShiftsService,
    private readonly employees: EmployeesService,
    @Optional()
    @Inject(SHIFTS_CLOCK)
    private readonly clock: () => Date = () => new Date(),
  ) {}

  /** Rows with the shift name and the employee, defaults first, newest start first. */
  private async select(
    tx: DbTransaction,
    scope: TxScope,
    extra?: SQL,
  ): Promise<AssignmentJoined[]> {
    return await tx
      .select({
        a: shiftAssignments,
        shiftName: shifts.name,
        e: {
          id: employees.id,
          employeeNo: employees.employeeNo,
          legalName: employees.legalName,
          preferredName: employees.preferredName,
          userId: employees.userId,
        },
      })
      .from(shiftAssignments)
      .innerJoin(
        shifts,
        and(
          eq(shifts.tenantId, shiftAssignments.tenantId),
          eq(shifts.organizationId, shiftAssignments.organizationId),
          eq(shifts.id, shiftAssignments.shiftId),
        ),
      )
      .leftJoin(
        employees,
        and(
          eq(employees.tenantId, shiftAssignments.tenantId),
          eq(employees.organizationId, shiftAssignments.organizationId),
          eq(employees.id, shiftAssignments.employeeId),
        ),
      )
      .where(scoped(scope).where(shiftAssignments, extra))
      .orderBy(sql`${employees.legalName} asc nulls first`, desc(shiftAssignments.effectiveFrom));
  }

  async list(query: ListShiftAssignmentsQuery): Promise<ShiftAssignmentDto[]> {
    const { scope, actor } = this.caller.current();
    const rows = await withTx(
      this.db,
      scope,
      actor,
      async (tx) =>
        await this.select(
          tx,
          scope,
          query.employeeId ? eq(shiftAssignments.employeeId, query.employeeId) : undefined,
        ),
      READ_ONLY,
    );
    return rows.map(toAssignmentDto);
  }

  async create(body: CreateShiftAssignmentBody): Promise<ShiftAssignmentDto> {
    const { scope, actor, principal } = this.caller.current();
    if (body.effectiveTo != null && body.effectiveTo < body.effectiveFrom) {
      throw badRequest(END_BEFORE_START);
    }
    try {
      const joined = await withTx(this.db, scope, actor, async (tx) => {
        const employeeId = body.employeeId ?? null;
        if (employeeId !== null) await this.employees.getEmployeeRef(tx, scope, employeeId);
        await this.shifts.lockActiveShift(tx, scope, body.shiftId);
        const [row] = await tx
          .insert(shiftAssignments)
          .values({
            ...scope,
            employeeId,
            shiftId: body.shiftId,
            weekdays: normalizeWeekdays(body.weekdays),
            effectiveFrom: body.effectiveFrom,
            effectiveTo: body.effectiveTo ?? null,
            createdBy: principal.userId,
          })
          .returning();
        if (row === undefined) throw new Error('assignment insert returned no row');
        await queueRecalc(tx, scope, row, null, kathmanduDay(this.clock()));
        return await this.readBack(tx, scope, row.id);
      });
      return toAssignmentDto(joined);
    } catch (error) {
      throw shiftsDbError(error) ?? error;
    }
  }

  async update(id: string, body: UpdateShiftAssignmentBody): Promise<ShiftAssignmentDto> {
    const { scope, actor } = this.caller.current();
    try {
      const joined = await withTx(this.db, scope, actor, async (tx) => {
        const [row] = await tx
          .select()
          .from(shiftAssignments)
          .where(scoped(scope).where(shiftAssignments, eq(shiftAssignments.id, id)))
          .for('update');
        if (row === undefined) throw notFound('Shift assignment');
        const patch = body.assignment;
        const merged = {
          weekdays: patch.weekdays ? normalizeWeekdays(patch.weekdays) : row.weekdays,
          effectiveFrom: patch.effectiveFrom ?? row.effectiveFrom,
          effectiveTo: patch.effectiveTo === undefined ? row.effectiveTo : patch.effectiveTo,
        };
        if (merged.effectiveTo !== null && merged.effectiveTo < merged.effectiveFrom) {
          throw badRequest(END_BEFORE_START);
        }
        // An edit may not make a retired shift effective again (today or later); past corrections are allowed.
        if (merged.effectiveTo === null || merged.effectiveTo >= kathmanduDay(this.clock())) {
          await this.shifts.lockActiveShift(tx, scope, row.shiftId);
        }
        const next = await updateVersioned(tx, shiftAssignments, id, body.expectedVersion, {
          ...merged,
          updatedAt: new Date(),
        });
        await queueRecalc(tx, scope, next, row, kathmanduDay(this.clock()));
        return await this.readBack(tx, scope, id);
      });
      return toAssignmentDto(joined);
    } catch (error) {
      throw shiftsDbError(error) ?? error;
    }
  }

  private async readBack(tx: DbTransaction, scope: TxScope, id: string): Promise<AssignmentJoined> {
    const [joined] = await this.select(tx, scope, eq(shiftAssignments.id, id));
    if (joined === undefined) throw notFound('Shift assignment');
    return joined;
  }
}
