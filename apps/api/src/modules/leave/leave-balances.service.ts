// The leave balance ledger (P7 unit H11): a balance is the sum of append-only ledger rows, never stored. writeEntry
// is the one writer, idempotent per source; adjustments are HR's manual rows. Private (sensitive) types are left out
// for a caller without leave.sensitive.read over the employee.
import { randomUUID } from 'node:crypto';

import {
  type CreateLeaveAdjustmentBody,
  type LeaveBalanceDto,
  type LeaveBalanceEntryDto,
  type ListLeaveBalanceEntriesQuery,
  type ListLeaveBalancesQuery,
} from '@bos/contracts';
import { employees, leaveBalanceEntries, leaveTypes, leaveYears, scoped } from '@bos/db';
import { fromHundredths, toHundredths } from '@bos/people-rules';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { and, asc, count, desc, eq, gte, inArray, lte, ne, sql, type SQL } from 'drizzle-orm';

import { can } from '../../platform/authz/can';
import type { Principal } from '../../platform/authz/principal';
import { DB, type Db } from '../../platform/db/db.module';
import { withIdempotency } from '../../platform/db/idempotency';
import { READ_ONLY, withTx, type DbTransaction, type TxScope } from '../../platform/db/tx';
import { EmployeesService } from '../employees/employees.service';
import { employeeRefFor } from '../employees/structure/employee-ref';
import { kathmanduDay } from '../invoices/invoice-support';
import { pendingDaysByEmployeeType } from './requests/leave-pending';
import { LEAVE_CLOCK, LeaveConfigService } from './leave-config.service';
import { LeaveCaller } from './leave.caller';
import {
  LEAVE_ACCRUED_KINDS,
  LEAVE_TAKEN_KINDS,
  badRequest,
  conflict,
  leaveDbError,
  notFound,
} from './leave.rules';

export interface WriteLeaveEntry {
  employeeId: string;
  leaveTypeId: string;
  leaveYearId: string;
  entryKind:
    | 'opening'
    | 'accrual'
    | 'taken'
    | 'returned'
    | 'carry_forward'
    | 'expiry'
    | 'adjustment'
    | 'comp_credit';
  days: string;
  effectiveDate: string;
  sourceType: 'leave_request' | 'leave_accrual_run' | 'leave_year' | 'manual';
  /** Null only for 'manual': the row's own id is used. */
  sourceId: string | null;
  note?: string;
  createdBy: string | null;
}

type EntryRow = typeof leaveBalanceEntries.$inferSelect;

export function toEntryDto(row: EntryRow): LeaveBalanceEntryDto {
  return {
    id: row.id,
    employeeId: row.employeeId,
    leaveTypeId: row.leaveTypeId,
    leaveYearId: row.leaveYearId,
    entryKind: row.entryKind,
    days: row.days,
    effectiveDate: row.effectiveDate,
    sourceType: row.sourceType,
    sourceId: row.sourceId,
    note: row.note,
    createdBy: row.createdBy,
    createdAt: row.createdAt.toISOString(),
  };
}

/** The eight columns of leave_balance_entries_source_unique. */
const SOURCE_KEY = [
  leaveBalanceEntries.tenantId,
  leaveBalanceEntries.organizationId,
  leaveBalanceEntries.employeeId,
  leaveBalanceEntries.leaveTypeId,
  leaveBalanceEntries.leaveYearId,
  leaveBalanceEntries.entryKind,
  leaveBalanceEntries.sourceType,
  leaveBalanceEntries.sourceId,
];

/** A day amount in its 2-place form ('1.5' -> '1.50'). */
const twoPlaces = (days: string): string => fromHundredths(toHundredths(days));

@Injectable()
export class LeaveBalancesService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: LeaveCaller,
    private readonly employees: EmployeesService,
    private readonly config: LeaveConfigService,
    @Optional()
    @Inject(LEAVE_CLOCK)
    private readonly clock: () => Date = () => new Date(),
  ) {}

  // For other units (ledger api.md section 9d). The caller opens the transaction.

  async balanceOf(
    tx: DbTransaction,
    scope: TxScope,
    employeeId: string,
    leaveTypeId: string,
    leaveYearId: string,
  ): Promise<string> {
    const e = leaveBalanceEntries;
    const [row] = await tx
      .select({ total: sql<string>`coalesce(sum(${e.days}), 0)::numeric(8,2)::text` })
      .from(e)
      .where(
        scoped(scope).where(
          e,
          and(
            eq(e.employeeId, employeeId),
            eq(e.leaveTypeId, leaveTypeId),
            eq(e.leaveYearId, leaveYearId),
          ),
        ),
      );
    return row?.total ?? '0.00';
  }

  async writeEntry(
    tx: DbTransaction,
    scope: TxScope,
    entry: WriteLeaveEntry,
  ): Promise<{ id: string; created: boolean }> {
    if (entry.sourceId === null && entry.sourceType !== 'manual')
      throw new Error('writeEntry: sourceId is required');
    const id = randomUUID();
    const sourceId = entry.sourceId ?? id;
    const e = leaveBalanceEntries;
    const [inserted] = await tx
      .insert(e)
      .values({
        ...scope,
        id,
        employeeId: entry.employeeId,
        leaveTypeId: entry.leaveTypeId,
        leaveYearId: entry.leaveYearId,
        entryKind: entry.entryKind,
        days: entry.days,
        effectiveDate: entry.effectiveDate,
        sourceType: entry.sourceType,
        sourceId,
        note: entry.note ?? null,
        createdBy: entry.createdBy,
      })
      .onConflictDoNothing({ target: SOURCE_KEY })
      .returning({ id: e.id });
    if (inserted !== undefined) return { id: inserted.id, created: true };
    const [existing] = await tx
      .select({ id: e.id })
      .from(e)
      .where(
        scoped(scope).where(
          e,
          and(
            eq(e.employeeId, entry.employeeId),
            eq(e.leaveTypeId, entry.leaveTypeId),
            eq(e.leaveYearId, entry.leaveYearId),
            eq(e.entryKind, entry.entryKind),
            eq(e.sourceType, entry.sourceType),
            eq(e.sourceId, sourceId),
          ),
        ),
      )
      .limit(1);
    if (existing === undefined) throw new Error('writeEntry: the conflicting row is not visible');
    return { id: existing.id, created: false };
  }

  // Routes.

  async list(query: ListLeaveBalancesQuery): Promise<{ items: LeaveBalanceDto[]; total: number }> {
    const { scope, actor, principal } = this.caller.current();
    const today = this.today();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const year = await this.yearOfList(tx, scope, query.leaveYearId, today);
        if (year === null) return { items: [], total: 0 };

        const emp = employees;
        let people: (typeof employees.$inferSelect)[];
        let total: number;
        if (principal.grants.get('leave.read') === 'all') {
          const filters: SQL[] = [ne(emp.status, 'exited')];
          if (query.employeeId !== undefined) filters.push(eq(emp.id, query.employeeId));
          const where = scoped(scope).where(emp, and(...filters));
          people = await tx
            .select()
            .from(emp)
            .where(where)
            .orderBy(asc(emp.employeeNo))
            .limit(query.limit)
            .offset(query.offset);
          const [counted] = await tx.select({ n: count() }).from(emp).where(where);
          total = counted?.n ?? 0;
        } else {
          const own = await this.employees.employeeForUser(tx, scope, principal.userId);
          const rows =
            own === null || (query.employeeId !== undefined && query.employeeId !== own.id)
              ? []
              : await tx
                  .select()
                  .from(emp)
                  .where(scoped(scope).where(emp, eq(emp.id, own.id)));
          people = rows;
          total = rows.length;
        }

        const types = await tx
          .select()
          .from(leaveTypes)
          .where(scoped(scope).where(leaveTypes, eq(leaveTypes.status, 'active')))
          .orderBy(sql`lower(${leaveTypes.name})`);
        if (people.length === 0 || types.length === 0) return { items: [], total };

        const e = leaveBalanceEntries;
        const sums = await tx
          .select({
            employeeId: e.employeeId,
            leaveTypeId: e.leaveTypeId,
            entryKind: e.entryKind,
            days: sql<string>`sum(${e.days})::numeric(8,2)::text`,
          })
          .from(e)
          .where(
            scoped(scope).where(
              e,
              and(
                eq(e.leaveYearId, year.id),
                inArray(
                  e.employeeId,
                  people.map((p) => p.id),
                ),
              ),
            ),
          )
          .groupBy(e.employeeId, e.leaveTypeId, e.entryKind);
        const sumOf = (employeeId: string, typeId: string, kinds?: readonly string[]): number =>
          sums
            .filter(
              (s) =>
                s.employeeId === employeeId &&
                s.leaveTypeId === typeId &&
                (kinds === undefined || kinds.includes(s.entryKind)),
            )
            .reduce((acc, s) => acc + toHundredths(s.days), 0);

        const items: LeaveBalanceDto[] = [];
        const pending = await pendingDaysByEmployeeType(
          tx,
          scope,
          people.map((person) => person.id),
          year.startDate,
          year.endDate,
        );
        for (const person of people) {
          for (const type of types) {
            if (!this.canRead(principal, scope, person.userId, type.sensitive)) continue;
            items.push({
              employee: employeeRefFor(principal, scope, person),
              leaveTypeId: type.id,
              leaveTypeName: type.name,
              leaveYearId: year.id,
              leaveYearLabel: year.label,
              balanceDays: fromHundredths(sumOf(person.id, type.id)),
              accruedDays: fromHundredths(sumOf(person.id, type.id, LEAVE_ACCRUED_KINDS)),
              takenDays: fromHundredths(-sumOf(person.id, type.id, LEAVE_TAKEN_KINDS)),
              pendingDays: fromHundredths(pending.get(`${person.id}:${type.id}`) ?? 0),
            });
          }
        }
        return { items, total };
      },
      READ_ONLY,
    );
  }

  async entries(
    employeeId: string,
    query: ListLeaveBalanceEntriesQuery,
  ): Promise<LeaveBalanceEntryDto[]> {
    const { scope, actor, principal } = this.caller.current();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const emp = await this.employees.getEmployeeRef(tx, scope, employeeId);
        if (!this.canRead(principal, scope, emp.userId, false)) throw notFound('Employee');
        const e = leaveBalanceEntries;
        const filters: SQL[] = [eq(e.employeeId, employeeId)];
        if (query.leaveTypeId !== undefined) filters.push(eq(e.leaveTypeId, query.leaveTypeId));
        if (query.leaveYearId !== undefined) filters.push(eq(e.leaveYearId, query.leaveYearId));
        const rows = await tx
          .select({ entry: e, sensitive: leaveTypes.sensitive })
          .from(e)
          .innerJoin(
            leaveTypes,
            and(
              eq(leaveTypes.tenantId, e.tenantId),
              eq(leaveTypes.organizationId, e.organizationId),
              eq(leaveTypes.id, e.leaveTypeId),
            ),
          )
          .where(scoped(scope).where(e, and(...filters)))
          .orderBy(asc(e.effectiveDate), asc(e.createdAt), asc(e.id));
        return rows
          .filter((r) => this.canRead(principal, scope, emp.userId, r.sensitive))
          .map((r) => toEntryDto(r.entry));
      },
      READ_ONLY,
    );
  }

  async adjust(
    body: CreateLeaveAdjustmentBody,
    idempotencyKey: string,
  ): Promise<LeaveBalanceEntryDto> {
    const { scope, actor, principal } = this.caller.current();
    try {
      return await withTx(this.db, scope, actor, async (tx) => {
        const done = await withIdempotency(
          tx,
          { command: 'leave.balance.adjust', key: idempotencyKey, body },
          async () => ({
            status: 201,
            response: await this.adjustInTx(tx, scope, principal, body),
          }),
        );
        return done.response;
      });
    } catch (error) {
      throw leaveDbError(error) ?? error;
    }
  }

  // Helpers.

  private today(): string {
    return kathmanduDay(this.clock());
  }

  /** `leave.read` over the employee, and `leave.sensitive.read` too for a private type. */
  private canRead(
    principal: Principal,
    scope: TxScope,
    ownerUserId: string | null,
    sensitive: boolean,
  ): boolean {
    const ref = { ...scope, ownerUserId };
    return (
      can(principal, 'leave.read', ref).allowed &&
      (!sensitive || can(principal, 'leave.sensitive.read', ref).allowed)
    );
  }

  /** The asked year (404 when missing), else the year covering today, else the latest; null when none exists. */
  private async yearOfList(
    tx: DbTransaction,
    scope: TxScope,
    leaveYearId: string | undefined,
    today: string,
  ): Promise<typeof leaveYears.$inferSelect | null> {
    const y = leaveYears;
    if (leaveYearId !== undefined) {
      const [row] = await tx
        .select()
        .from(y)
        .where(scoped(scope).where(y, eq(y.id, leaveYearId)));
      if (row === undefined) throw notFound('Leave year');
      return row;
    }
    const [covering] = await tx
      .select()
      .from(y)
      .where(scoped(scope).where(y, and(lte(y.startDate, today), gte(y.endDate, today))))
      .limit(1);
    if (covering !== undefined) return covering;
    const [latest] = await tx
      .select()
      .from(y)
      .where(scoped(scope).where(y))
      .orderBy(desc(y.startDate))
      .limit(1);
    return latest ?? null;
  }

  private async adjustInTx(
    tx: DbTransaction,
    scope: TxScope,
    principal: Principal,
    body: CreateLeaveAdjustmentBody,
  ): Promise<LeaveBalanceEntryDto> {
    await this.employees.getEmployeeRef(tx, scope, body.employeeId);
    const [type] = await tx
      .select({ id: leaveTypes.id })
      .from(leaveTypes)
      .where(scoped(scope).where(leaveTypes, eq(leaveTypes.id, body.leaveTypeId)));
    if (type === undefined) throw notFound('Leave type');
    const [year] = await tx
      .select()
      .from(leaveYears)
      .where(scoped(scope).where(leaveYears, eq(leaveYears.id, body.leaveYearId)));
    if (year === undefined) throw notFound('Leave year');
    if (year.status === 'closed') throw conflict('This leave year is closed.');
    if (body.effectiveDate < year.startDate || body.effectiveDate > year.endDate)
      throw badRequest('The date must be inside the leave year.');

    const d = toHundredths(body.days);
    if (body.entryKind === 'comp_credit' && d <= 0)
      throw badRequest('Enter a number of days above zero.');
    if (d === 0) throw badRequest('Enter a number of days other than zero.');

    const after =
      toHundredths(await this.balanceOf(tx, scope, body.employeeId, type.id, year.id)) + d;
    if (after < 0) {
      const p = await this.config.policyInForce(tx, scope, type.id, body.effectiveDate);
      const allowed =
        p !== null &&
        p.allowNegative &&
        (p.negativeLimitDays === null || after >= -toHundredths(p.negativeLimitDays));
      if (!allowed) throw conflict('This would take the balance below what the rule allows.');
    }

    const { id } = await this.writeEntry(tx, scope, {
      employeeId: body.employeeId,
      leaveTypeId: type.id,
      leaveYearId: year.id,
      entryKind: body.entryKind,
      days: twoPlaces(body.days),
      effectiveDate: body.effectiveDate,
      sourceType: 'manual',
      sourceId: null,
      note: body.note,
      createdBy: principal.userId,
    });
    const [row] = await tx
      .select()
      .from(leaveBalanceEntries)
      .where(scoped(scope).where(leaveBalanceEntries, eq(leaveBalanceEntries.id, id)));
    return toEntryDto(row!);
  }
}
