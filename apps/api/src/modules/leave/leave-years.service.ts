// Leave years (P7 unit H11): the AD start and end days of one year of balances. Only yearFor creates a year by itself
// (for H12, H20, H23); the daily steps and accrual use findYear and skip or refuse when none exists. Closing a year
// carries unused days into the next one up to the rule's cap and expires the rest.
import { type CreateLeaveYearBody, type LeaveYearBasis, type LeaveYearDto } from '@bos/contracts';
import { leaveBalanceEntries, leaveYears, scoped } from '@bos/db';
import { bsMonthOfDay, bsMonthRange, bsYearRange, fiscalYearOf } from '@bos/locale';
import {
  addDays,
  carriedDaysToExpire,
  carryExpiryDay,
  carryForward,
  fromHundredths,
  toHundredths,
} from '@bos/people-rules';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { and, asc, desc, eq, gte, inArray, lt, lte, sql } from 'drizzle-orm';

import { DB, type Db } from '../../platform/db/db.module';
import { updateVersioned } from '../../platform/db/idempotency';
import { READ_ONLY, withTx, type DbTransaction, type TxScope } from '../../platform/db/tx';
import { readSetting } from '../../platform/settings/settings.service';
import { kathmanduDay } from '../invoices/invoice-support';
import { finalMonthlyPeriod, monthlyAccrualOutstanding } from './leave-accrual-periods';
import { LeaveBalancesService } from './leave-balances.service';
import { LEAVE_CLOCK, LeaveConfigService, type PeopleVersionBody } from './leave-config.service';
import { LeaveCaller } from './leave.caller';
import { badRequest, conflict, kathmanduMidnight, leaveDbError, notFound } from './leave.rules';

export type LeaveYearRow = typeof leaveYears.$inferSelect;

/** The leave year of `basis` holding `day`: its label and AD bounds (inclusive). Throws RangeError outside BS 2000-2090. */
export function bounds(
  basis: LeaveYearBasis,
  day: string,
): { label: string; start: string; end: string } {
  if (basis === 'fiscal_year') {
    const label = fiscalYearOf(kathmanduMidnight(day));
    const { start, end } = bsYearRange(label);
    return { label, start, end };
  }
  const y = bsMonthOfDay(day).bsYear;
  return { label: String(y), start: bsMonthRange(y, 1).start, end: bsMonthRange(y, 12).end };
}

export function toYearDto(row: LeaveYearRow): LeaveYearDto {
  return {
    id: row.id,
    label: row.label,
    startDate: row.startDate,
    endDate: row.endDate,
    basis: row.basis,
    status: row.status,
    closedAt: row.closedAt?.toISOString() ?? null,
    closedBy: row.closedBy,
    version: row.version,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

@Injectable()
export class LeaveYearsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: LeaveCaller,
    private readonly balances: LeaveBalancesService,
    private readonly config: LeaveConfigService,
    @Optional()
    @Inject(LEAVE_CLOCK)
    private readonly clock: () => Date = () => new Date(),
  ) {}

  // For other units (ledger api.md section 9d). The caller opens the transaction.

  /** The year holding `day`; a missing one is created on the entity's year basis. */
  async yearFor(
    tx: DbTransaction,
    scope: TxScope,
    day: string,
  ): Promise<{ id: string; label: string; startDate: string; endDate: string }> {
    const found = await this.findYear(tx, scope, day);
    if (found !== null) return pick(found);
    const basis = (await readSetting(tx, scope, 'people.leave.year_basis')).value;
    let b: { label: string; start: string; end: string };
    try {
      b = bounds(basis, day);
    } catch (error) {
      if (error instanceof RangeError)
        throw badRequest('This date is outside the supported calendar.');
      throw error;
    }
    try {
      await tx
        .insert(leaveYears)
        .values({ ...scope, label: b.label, startDate: b.start, endDate: b.end, basis })
        .onConflictDoNothing();
    } catch (error) {
      throw leaveDbError(error) ?? error;
    }
    const made = await this.findYear(tx, scope, day);
    if (made === null) throw new Error('yearFor: the leave year is not visible');
    return pick(made);
  }

  /** The year holding `day`, or null. Never creates one (the daily steps and accrual use it). */
  async findYear(tx: DbTransaction, scope: TxScope, day: string): Promise<LeaveYearRow | null> {
    const y = leaveYears;
    const [row] = await tx
      .select()
      .from(y)
      .where(scoped(scope).where(y, and(lte(y.startDate, day), gte(y.endDate, day))))
      .limit(1);
    return row ?? null;
  }

  // For the daily step.

  /** Closes every open year that ended before `day` whose next year is open; returns the ledger rows written. */
  async closeEnded(tx: DbTransaction, scope: TxScope, day: string): Promise<number> {
    const y = leaveYears;
    const ended = await tx
      .select()
      .from(y)
      .where(scoped(scope).where(y, and(eq(y.status, 'open'), lt(y.endDate, day))))
      .orderBy(asc(y.startDate))
      .for('update');
    let written = 0;
    for (const row of ended) {
      const next = await this.findYear(tx, scope, addDays(row.endDate, 1));
      // Stop at the oldest blocked year: later years must not close before it.
      if (
        next === null ||
        next.status !== 'open' ||
        (await this.finalAccrualOutstanding(tx, scope, row))
      )
        break;
      written += await this.expireCarried(tx, scope, row.endDate, row.id);
      written += await this.closeOne(tx, scope, row, next, null);
      await tx
        .update(y)
        .set({
          status: 'closed',
          closedAt: new Date(),
          closedBy: null,
          updatedAt: new Date(),
          version: sql`${y.version} + 1`,
        })
        .where(scoped(scope).where(y, eq(y.id, row.id)));
    }
    return written;
  }

  /** Expires carried days still unused on their expiry day (carried days are used first); returns rows written. */
  async expireCarried(
    tx: DbTransaction,
    scope: TxScope,
    day: string,
    yearId?: string,
  ): Promise<number> {
    const e = leaveBalanceEntries;
    const y = leaveYears;
    const carried = await tx
      .select({ entry: e, year: y })
      .from(e)
      .innerJoin(
        y,
        and(
          eq(y.tenantId, e.tenantId),
          eq(y.organizationId, e.organizationId),
          eq(y.id, e.leaveYearId),
        ),
      )
      .where(
        scoped(scope).where(
          e,
          and(
            eq(e.entryKind, 'carry_forward'),
            eq(y.status, 'open'),
            yearId === undefined ? undefined : eq(y.id, yearId),
          ),
        ),
      )
      .orderBy(asc(e.createdAt), asc(e.id));
    let written = 0;
    for (const { entry, year } of carried) {
      const p = await this.config.policyInForce(tx, scope, entry.leaveTypeId, year.startDate);
      const expiry = carryExpiryDay(
        year.startDate,
        p?.carryForwardExpiryMonths ?? null,
        (bsYear, bsMonth) => bsMonthRange(bsYear, bsMonth).start,
        bsMonthOfDay,
      );
      if (expiry === null || day < expiry) continue;
      const [taken] = await tx
        .select({ total: sql<string>`coalesce(sum(${e.days}), 0)::numeric(8,2)::text` })
        .from(e)
        .where(
          scoped(scope).where(
            e,
            and(
              eq(e.employeeId, entry.employeeId),
              eq(e.leaveTypeId, entry.leaveTypeId),
              eq(e.leaveYearId, year.id),
              inArray(e.entryKind, ['taken', 'returned']),
              lt(e.effectiveDate, expiry),
            ),
          ),
        );
      const used = Math.max(0, -toHundredths(taken?.total ?? '0.00'));
      const balance = await this.balances.balanceOf(
        tx,
        scope,
        entry.employeeId,
        entry.leaveTypeId,
        year.id,
      );
      const x = carriedDaysToExpire(toHundredths(entry.days), used, toHundredths(balance));
      if (x <= 0) continue;
      const r = await this.balances.writeEntry(tx, scope, {
        employeeId: entry.employeeId,
        leaveTypeId: entry.leaveTypeId,
        leaveYearId: year.id,
        entryKind: 'expiry',
        days: fromHundredths(-x),
        effectiveDate: expiry,
        sourceType: 'leave_year',
        sourceId: entry.sourceId,
        createdBy: null,
      });
      if (r.created) written += 1;
    }
    return written;
  }

  // Routes.

  async list(): Promise<LeaveYearDto[]> {
    const { scope, actor } = this.caller.current();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const rows = await tx
          .select()
          .from(leaveYears)
          .where(scoped(scope).where(leaveYears))
          .orderBy(desc(leaveYears.startDate));
        return rows.map(toYearDto);
      },
      READ_ONLY,
    );
  }

  async create(body: CreateLeaveYearBody): Promise<LeaveYearDto> {
    const { scope, actor } = this.caller.current();
    if (body.endDate <= body.startDate)
      throw badRequest('The last day must be after the first day.');
    try {
      bsMonthOfDay(body.startDate);
      bsMonthOfDay(body.endDate);
    } catch (error) {
      if (error instanceof RangeError)
        throw badRequest('This date is outside the supported calendar.');
      throw error;
    }
    try {
      return await withTx(this.db, scope, actor, async (tx) => {
        const basis = (await readSetting(tx, scope, 'people.leave.year_basis')).value;
        const [row] = await tx
          .insert(leaveYears)
          .values({
            ...scope,
            label: body.label,
            startDate: body.startDate,
            endDate: body.endDate,
            basis,
          })
          .returning();
        return toYearDto(row!);
      });
    } catch (error) {
      throw leaveDbError(error) ?? error;
    }
  }

  async close(id: string, body: PeopleVersionBody): Promise<LeaveYearDto> {
    const { scope, actor, principal } = this.caller.current();
    const today = kathmanduDay(this.clock());
    try {
      return await withTx(this.db, scope, actor, async (tx) => {
        const [row] = await tx
          .select()
          .from(leaveYears)
          .where(scoped(scope).where(leaveYears, eq(leaveYears.id, id)))
          .for('update');
        if (row === undefined) throw notFound('Leave year');
        if (row.status === 'closed') return toYearDto(row);
        if (row.endDate >= today)
          throw conflict('A leave year can be closed only after its last day.');
        const next = await this.findYear(tx, scope, addDays(row.endDate, 1));
        if (next === null || next.status !== 'open')
          throw conflict(
            'Open the next leave year first, so unused days have a year to carry into.',
          );
        const [earlier] = await tx
          .select({ id: leaveYears.id })
          .from(leaveYears)
          .where(
            scoped(scope).where(
              leaveYears,
              and(eq(leaveYears.status, 'open'), lt(leaveYears.startDate, row.startDate)),
            ),
          )
          .limit(1);
        if (earlier !== undefined) throw conflict('Close the earlier leave years first.');
        if (await this.finalAccrualOutstanding(tx, scope, row))
          throw conflict('Complete the final monthly accrual before closing this leave year.');
        await this.expireCarried(tx, scope, row.endDate, row.id);
        await this.closeOne(tx, scope, row, next, principal.userId);
        const closed = await updateVersioned(tx, leaveYears, id, body.expectedVersion, {
          status: 'closed',
          closedAt: new Date(),
          closedBy: principal.userId,
          updatedAt: new Date(),
        });
        return toYearDto(closed);
      });
    } catch (error) {
      throw leaveDbError(error) ?? error;
    }
  }

  // Helpers.

  private async finalAccrualOutstanding(
    tx: DbTransaction,
    scope: TxScope,
    year: LeaveYearRow,
  ): Promise<boolean> {
    const period = finalMonthlyPeriod(year);
    return period !== null && (await monthlyAccrualOutstanding(tx, scope, this.config, period));
  }

  /** Carries each (employee, type) balance of `year` into `next` up to the cap, and expires the rest. */
  private async closeOne(
    tx: DbTransaction,
    scope: TxScope,
    year: LeaveYearRow,
    next: LeaveYearRow,
    userId: string | null,
  ): Promise<number> {
    const e = leaveBalanceEntries;
    const sums = await tx
      .select({
        employeeId: e.employeeId,
        leaveTypeId: e.leaveTypeId,
        total: sql<string>`sum(${e.days})::numeric(8,2)::text`,
      })
      .from(e)
      .where(scoped(scope).where(e, eq(e.leaveYearId, year.id)))
      .groupBy(e.employeeId, e.leaveTypeId)
      .orderBy(asc(e.employeeId), asc(e.leaveTypeId));
    let written = 0;
    for (const s of sums) {
      const p = await this.config.policyInForce(tx, scope, s.leaveTypeId, year.endDate);
      const cap =
        p === null
          ? 0
          : p.carryForwardCapDays === null
            ? null
            : toHundredths(p.carryForwardCapDays);
      const { carry, expire } = carryForward(toHundredths(s.total), cap);
      if (carry > 0) {
        const r = await this.balances.writeEntry(tx, scope, {
          employeeId: s.employeeId,
          leaveTypeId: s.leaveTypeId,
          leaveYearId: next.id,
          entryKind: 'carry_forward',
          days: fromHundredths(carry),
          effectiveDate: next.startDate,
          sourceType: 'leave_year',
          sourceId: year.id,
          createdBy: userId,
        });
        if (r.created) written += 1;
      }
      if (expire > 0) {
        const r = await this.balances.writeEntry(tx, scope, {
          employeeId: s.employeeId,
          leaveTypeId: s.leaveTypeId,
          leaveYearId: year.id,
          entryKind: 'expiry',
          days: fromHundredths(-expire),
          effectiveDate: year.endDate,
          sourceType: 'leave_year',
          sourceId: year.id,
          createdBy: userId,
        });
        if (r.created) written += 1;
      }
    }
    return written;
  }
}

function pick(row: LeaveYearRow): {
  id: string;
  label: string;
  startDate: string;
  endDate: string;
} {
  return { id: row.id, label: row.label, startDate: row.startDate, endDate: row.endDate };
}
