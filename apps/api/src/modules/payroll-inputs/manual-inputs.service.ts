import type {
  CreatePayrollManualInputBody,
  ListPayrollManualInputsQuery,
  PayrollManualInputDto,
  PeopleVersionBodySchema,
  UpdatePayrollManualInputBody,
} from '@bos/contracts';
import { employees, payrollInputRegisters, payrollManualInputs, scoped } from '@bos/db';
import { parseDecimal } from '@bos/money-rules';
import { Inject, Injectable } from '@nestjs/common';
import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import type { z } from 'zod';

import { DB, type Db } from '../../platform/db/db.module';
import { updateVersioned } from '../../platform/db/idempotency';
import { READ_ONLY, withTx, type DbTransaction, type TxScope } from '../../platform/db/tx';
import { AttendancePeriodsService } from '../attendance/periods/periods.service';
import { EmployeesService } from '../employees/employees.service';
import { displayNameOf } from '../employees/employees.rules';
import { PayrollInputsCaller } from './payroll-inputs.caller';
import {
  badRequest,
  manualInputNotEditable,
  notFound,
  payrollInputsDbError,
  creatorCannotApprove,
  registerLocked,
} from './payroll-inputs.rules';

type PeopleVersionBody = z.infer<typeof PeopleVersionBodySchema>;
type ManualRow = typeof payrollManualInputs.$inferSelect;
interface Ref {
  id: string;
  employeeNo: string;
  displayName: string;
  userId: string | null;
}

@Injectable()
export class PayrollManualInputsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: PayrollInputsCaller,
    private readonly employees: EmployeesService,
    private readonly periods: AttendancePeriodsService,
  ) {}

  async list(query: ListPayrollManualInputsQuery): Promise<PayrollManualInputDto[]> {
    const { scope, actor } = this.caller.current();
    return await withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const rows = await tx
          .select()
          .from(payrollManualInputs)
          .where(
            scoped(scope).where(
              payrollManualInputs,
              and(
                query.periodId === undefined
                  ? undefined
                  : eq(payrollManualInputs.periodId, query.periodId),
                query.status === undefined
                  ? undefined
                  : eq(payrollManualInputs.status, query.status),
              ),
            ),
          )
          .orderBy(desc(payrollManualInputs.createdAt), asc(payrollManualInputs.id))
          .limit(500);
        if (rows.length === 0) return [];
        const refs = await this.refs(
          tx,
          scope,
          rows.map((row) => row.employeeId),
        );
        return rows.map((row) => this.toDto(row, refs.get(row.employeeId)!));
      },
      READ_ONLY,
    );
  }

  async create(body: CreatePayrollManualInputBody): Promise<PayrollManualInputDto> {
    const { scope, actor, principal } = this.caller.current();
    try {
      return await withTx(this.db, scope, actor, async (tx) => {
        const ref = await this.employees.getEmployeeRef(tx, scope, body.employeeId);
        await this.periods.getPeriod(tx, scope, body.periodId);
        if (await this.periodLocked(tx, scope, body.periodId)) throw registerLocked();
        if (!parseDecimal(body.amountNpr).gt(0)) throw badRequest('Enter an amount above zero.');
        const [row] = await tx
          .insert(payrollManualInputs)
          .values({
            tenantId: scope.tenantId,
            organizationId: scope.organizationId,
            employeeId: body.employeeId,
            periodId: body.periodId,
            kind: body.kind,
            amountNpr: body.amountNpr,
            reason: body.reason,
            enteredBy: principal.userId,
          })
          .returning();
        if (row === undefined) throw new Error('manual input insert returned no row');
        return this.toDto(row, ref);
      });
    } catch (error) {
      throw payrollInputsDbError(error) ?? error;
    }
  }

  async update(id: string, body: UpdatePayrollManualInputBody): Promise<PayrollManualInputDto> {
    const { scope, actor } = this.caller.current();
    try {
      return await withTx(this.db, scope, actor, async (tx) => {
        const row = await this.load(tx, scope, id);
        if (row.status !== 'draft') throw manualInputNotEditable();
        if (await this.periodLocked(tx, scope, row.periodId)) throw registerLocked();
        if (body.input.amountNpr !== undefined && !parseDecimal(body.input.amountNpr).gt(0)) {
          throw badRequest('Enter an amount above zero.');
        }
        const set: Partial<typeof payrollManualInputs.$inferInsert> = { updatedAt: new Date() };
        if (body.input.kind !== undefined) set.kind = body.input.kind;
        if (body.input.amountNpr !== undefined) set.amountNpr = body.input.amountNpr;
        if (body.input.reason !== undefined) set.reason = body.input.reason;
        const updated = await updateVersioned(
          tx,
          payrollManualInputs,
          id,
          body.expectedVersion,
          set,
        );
        const ref = await this.employees.getEmployeeRef(tx, scope, updated.employeeId);
        return this.toDto(updated, ref);
      });
    } catch (error) {
      throw payrollInputsDbError(error) ?? error;
    }
  }

  async approve(id: string, body: PeopleVersionBody): Promise<PayrollManualInputDto> {
    const { scope, actor, principal } = this.caller.current();
    try {
      return await withTx(this.db, scope, actor, async (tx) => {
        const row = await this.load(tx, scope, id);
        if (row.status !== 'draft') throw manualInputNotEditable();
        if (row.enteredBy === principal.userId) throw creatorCannotApprove();
        if (await this.periodLocked(tx, scope, row.periodId)) throw registerLocked();
        const now = new Date();
        const updated = await updateVersioned(tx, payrollManualInputs, id, body.expectedVersion, {
          status: 'approved',
          approvedBy: principal.userId,
          approvedAt: now,
          updatedAt: now,
        });
        const ref = await this.employees.getEmployeeRef(tx, scope, updated.employeeId);
        return this.toDto(updated, ref);
      });
    } catch (error) {
      throw payrollInputsDbError(error) ?? error;
    }
  }

  async cancel(id: string, body: PeopleVersionBody): Promise<PayrollManualInputDto> {
    const { scope, actor } = this.caller.current();
    try {
      return await withTx(this.db, scope, actor, async (tx) => {
        const row = await this.load(tx, scope, id);
        if (row.status === 'cancelled') throw manualInputNotEditable();
        if (await this.periodLocked(tx, scope, row.periodId)) throw registerLocked();
        const updated = await updateVersioned(tx, payrollManualInputs, id, body.expectedVersion, {
          status: 'cancelled',
          approvedBy: null,
          approvedAt: null,
          updatedAt: new Date(),
        });
        const ref = await this.employees.getEmployeeRef(tx, scope, updated.employeeId);
        return this.toDto(updated, ref);
      });
    } catch (error) {
      throw payrollInputsDbError(error) ?? error;
    }
  }

  private toDto(row: ManualRow, ref: Ref): PayrollManualInputDto {
    return {
      id: row.id,
      employeeId: row.employeeId,
      periodId: row.periodId,
      kind: row.kind,
      amountNpr: row.amountNpr,
      reason: row.reason,
      status: row.status,
      enteredBy: row.enteredBy,
      approvedBy: row.approvedBy,
      approvedAt: row.approvedAt?.toISOString() ?? null,
      version: row.version,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      employee: {
        id: ref.id,
        employeeNo: ref.employeeNo,
        displayName: ref.displayName,
        userId: ref.userId,
      },
    };
  }

  private async refs(
    tx: DbTransaction,
    scope: TxScope,
    ids: readonly string[],
  ): Promise<Map<string, Ref>> {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return new Map();
    const rows = await tx
      .select({
        id: employees.id,
        employeeNo: employees.employeeNo,
        legalName: employees.legalName,
        preferredName: employees.preferredName,
        userId: employees.userId,
      })
      .from(employees)
      .where(scoped(scope).where(employees, inArray(employees.id, unique)));
    return new Map(
      rows.map((row) => [
        row.id,
        {
          id: row.id,
          employeeNo: row.employeeNo,
          displayName: displayNameOf(row),
          userId: row.userId,
        },
      ]),
    );
  }

  private async periodLocked(
    tx: DbTransaction,
    scope: TxScope,
    periodId: string,
  ): Promise<boolean> {
    const [row] = await tx
      .select({ id: payrollInputRegisters.id })
      .from(payrollInputRegisters)
      .where(
        scoped(scope).where(
          payrollInputRegisters,
          and(
            eq(payrollInputRegisters.periodId, periodId),
            eq(payrollInputRegisters.status, 'locked'),
          ),
        ),
      )
      .limit(1);
    return row !== undefined;
  }

  private async load(tx: DbTransaction, scope: TxScope, id: string): Promise<ManualRow> {
    const [row] = await tx
      .select()
      .from(payrollManualInputs)
      .where(scoped(scope).where(payrollManualInputs, eq(payrollManualInputs.id, id)))
      .for('update');
    if (row === undefined) throw notFound('Manual input');
    return row;
  }
}
