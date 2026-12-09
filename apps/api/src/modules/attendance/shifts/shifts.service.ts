// Shifts of the acting entity (P7 unit H19): list, create, edit, retire, and the "which shift on this date" resolver
// other units call. Every read and write runs inside withTx; the row audit trigger records each write.
import {
  type CreateShiftBody,
  type ShiftDto,
  type ShiftInput,
  type UpdateShiftBody,
} from '@bos/contracts';
import { scoped, shiftAssignments, shifts } from '@bos/db';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { and, asc, eq, gte, isNull, lte, or, sql, type SQL } from 'drizzle-orm';

import { DB, type Db, type DbTransaction } from '../../../platform/db/db.module';
import { updateVersioned } from '../../../platform/db/idempotency';
import { READ_ONLY, withTx, type TxScope } from '../../../platform/db/tx';
import { kathmanduDay } from '../../invoices/invoice-support';
import { AttendanceCaller } from '../attendance.caller';
import { queueRecalc } from './shift-recalc';
import {
  badRequest,
  checkShift,
  conflict,
  isoWeekdayOf,
  notFound,
  shiftsDbError,
  toWallTime,
} from './shifts.rules';

export interface ShiftOnDate {
  shiftId: string;
  startTime: string;
  endTime: string;
  crossesMidnight: boolean;
  breakMinutes: number;
  graceInMinutes: number;
  graceOutMinutes: number;
  fullDayMinutes: number;
  halfDayMinutes: number;
  overtimeAfterMinutes: number | null;
}

/** Injection token for a test clock; production uses the system time (pattern cost-rates.service.ts). */
export const SHIFTS_CLOCK = Symbol('SHIFTS_CLOCK');

export type ShiftRow = typeof shifts.$inferSelect;

export function toShiftDto(row: ShiftRow): ShiftDto {
  return {
    id: row.id,
    name: row.name,
    startTime: toWallTime(row.startTime),
    endTime: toWallTime(row.endTime),
    crossesMidnight: row.crossesMidnight,
    breakMinutes: row.breakMinutes,
    graceInMinutes: row.graceInMinutes,
    graceOutMinutes: row.graceOutMinutes,
    fullDayMinutes: row.fullDayMinutes,
    halfDayMinutes: row.halfDayMinutes,
    overtimeAfterMinutes: row.overtimeAfterMinutes,
    status: row.status,
    createdBy: row.createdBy,
    version: row.version,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

const TIME_FIELDS = [
  'startTime',
  'endTime',
  'breakMinutes',
  'graceInMinutes',
  'graceOutMinutes',
  'fullDayMinutes',
  'halfDayMinutes',
  'overtimeAfterMinutes',
] as const;

@Injectable()
export class ShiftsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: AttendanceCaller,
    @Optional()
    @Inject(SHIFTS_CLOCK)
    private readonly clock: () => Date = () => new Date(),
  ) {}

  /** For other units (ledger api.md section 11d). The caller opens the transaction. */
  async shiftOn(
    tx: DbTransaction,
    scope: TxScope,
    employeeId: string,
    day: string,
  ): Promise<ShiftOnDate | null> {
    const w = isoWeekdayOf(day);
    const find = async (owner: SQL) => {
      const [found] = await tx
        .select({ shift: shifts })
        .from(shiftAssignments)
        .innerJoin(
          shifts,
          and(
            eq(shifts.tenantId, shiftAssignments.tenantId),
            eq(shifts.organizationId, shiftAssignments.organizationId),
            eq(shifts.id, shiftAssignments.shiftId),
          ),
        )
        .where(
          scoped(scope).where(
            shiftAssignments,
            and(
              owner,
              lte(shiftAssignments.effectiveFrom, day),
              or(isNull(shiftAssignments.effectiveTo), gte(shiftAssignments.effectiveTo, day)),
              sql`${shiftAssignments.weekdays} @> ARRAY[${w}::smallint]`,
            ),
          ),
        )
        .limit(1);
      return found?.shift;
    };
    const row =
      (await find(eq(shiftAssignments.employeeId, employeeId))) ??
      (await find(isNull(shiftAssignments.employeeId)));
    if (row === undefined) return null;
    return {
      shiftId: row.id,
      startTime: toWallTime(row.startTime),
      endTime: toWallTime(row.endTime),
      crossesMidnight: row.crossesMidnight,
      breakMinutes: row.breakMinutes,
      graceInMinutes: row.graceInMinutes,
      graceOutMinutes: row.graceOutMinutes,
      fullDayMinutes: row.fullDayMinutes,
      halfDayMinutes: row.halfDayMinutes,
      overtimeAfterMinutes: row.overtimeAfterMinutes,
    };
  }

  async list(): Promise<ShiftDto[]> {
    const { scope, actor } = this.caller.current();
    const rows = await withTx(
      this.db,
      scope,
      actor,
      async (tx) =>
        await tx
          .select()
          .from(shifts)
          .where(scoped(scope).where(shifts))
          .orderBy(asc(shifts.status), sql`lower(${shifts.name})`),
      READ_ONLY,
    );
    return rows.map(toShiftDto);
  }

  async create(body: CreateShiftBody): Promise<ShiftDto> {
    const { scope, actor, principal } = this.caller.current();
    const { crossesMidnight, error } = checkShift(body);
    if (error !== null) throw badRequest(error);
    try {
      const row = await withTx(this.db, scope, actor, async (tx) => {
        const [inserted] = await tx
          .insert(shifts)
          .values({
            ...scope,
            name: body.name,
            startTime: body.startTime,
            endTime: body.endTime,
            crossesMidnight,
            breakMinutes: body.breakMinutes,
            graceInMinutes: body.graceInMinutes,
            graceOutMinutes: body.graceOutMinutes,
            fullDayMinutes: body.fullDayMinutes,
            halfDayMinutes: body.halfDayMinutes,
            overtimeAfterMinutes: body.overtimeAfterMinutes ?? null,
            createdBy: principal.userId,
          })
          .returning();
        if (inserted === undefined) throw new Error('shift insert returned no row');
        return inserted;
      });
      return toShiftDto(row);
    } catch (error_) {
      throw shiftsDbError(error_) ?? error_;
    }
  }

  async update(id: string, body: UpdateShiftBody): Promise<ShiftDto> {
    const { scope, actor } = this.caller.current();
    try {
      const next = await withTx(this.db, scope, actor, async (tx) => {
        const [row] = await tx
          .select()
          .from(shifts)
          .where(scoped(scope).where(shifts, eq(shifts.id, id)))
          .for('update');
        if (row === undefined) throw notFound('Shift');

        const patch = body.shift;
        const current: ShiftInput = {
          name: row.name,
          startTime: toWallTime(row.startTime),
          endTime: toWallTime(row.endTime),
          breakMinutes: row.breakMinutes,
          graceInMinutes: row.graceInMinutes,
          graceOutMinutes: row.graceOutMinutes,
          fullDayMinutes: row.fullDayMinutes,
          halfDayMinutes: row.halfDayMinutes,
          overtimeAfterMinutes: row.overtimeAfterMinutes,
        };
        const merged: ShiftInput = {
          name: patch.name ?? current.name,
          startTime: patch.startTime ?? current.startTime,
          endTime: patch.endTime ?? current.endTime,
          breakMinutes: patch.breakMinutes ?? current.breakMinutes,
          graceInMinutes: patch.graceInMinutes ?? current.graceInMinutes,
          graceOutMinutes: patch.graceOutMinutes ?? current.graceOutMinutes,
          fullDayMinutes: patch.fullDayMinutes ?? current.fullDayMinutes,
          halfDayMinutes: patch.halfDayMinutes ?? current.halfDayMinutes,
          overtimeAfterMinutes:
            patch.overtimeAfterMinutes === undefined
              ? current.overtimeAfterMinutes
              : patch.overtimeAfterMinutes,
        };
        const { crossesMidnight, error } = checkShift(merged);
        if (error !== null) throw badRequest(error);

        if (patch.status === 'retired' && row.status === 'active') {
          const [inUse] = await tx
            .select({ id: shiftAssignments.id })
            .from(shiftAssignments)
            .where(
              scoped(scope).where(
                shiftAssignments,
                and(
                  eq(shiftAssignments.shiftId, id),
                  or(
                    isNull(shiftAssignments.effectiveTo),
                    gte(shiftAssignments.effectiveTo, kathmanduDay(this.clock())),
                  ),
                ),
              ),
            )
            .limit(1);
          if (inUse !== undefined) {
            throw conflict('End or move the assignments that use this shift before retiring it.');
          }
        }

        const updated = await updateVersioned(tx, shifts, id, body.expectedVersion, {
          ...merged,
          crossesMidnight,
          status: patch.status ?? row.status,
          updatedAt: new Date(),
        });
        if (TIME_FIELDS.some((f) => merged[f] !== current[f])) {
          await this.assignmentsQueue(tx, scope, id);
        }
        return updated;
      });
      return toShiftDto(next);
    } catch (error) {
      throw shiftsDbError(error) ?? error;
    }
  }

  /** Locks an active shift for the length of the transaction; 404 for none, 409 for a retired one. */
  async lockActiveShift(tx: DbTransaction, scope: TxScope, shiftId: string): Promise<ShiftRow> {
    const [row] = await tx
      .select()
      .from(shifts)
      .where(scoped(scope).where(shifts, eq(shifts.id, shiftId)))
      .for('share');
    if (row === undefined) throw notFound('Shift');
    if (row.status === 'retired') throw conflict('This shift is retired; choose an active shift.');
    return row;
  }

  private async assignmentsQueue(
    tx: DbTransaction,
    scope: TxScope,
    shiftId: string,
  ): Promise<void> {
    const rows = await tx
      .select()
      .from(shiftAssignments)
      .where(scoped(scope).where(shiftAssignments, eq(shiftAssignments.shiftId, shiftId)));
    const today = kathmanduDay(this.clock());
    for (const row of rows) await queueRecalc(tx, scope, row, null, today);
  }
}
