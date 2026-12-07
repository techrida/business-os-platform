// Leave accrual runs (P7 unit H11): one run per period (one BS month, or one whole leave year) credits each eligible
// employee's ledger, prorated by the days employed and capped by the rule's maximum balance. A re-run of a period adds
// nothing: the ledger's unique source key holds one accrual row per (employee, type, run).
import { type LeaveAccrualRunDto, type RunLeaveAccrualBody } from '@bos/contracts';
import { employees, leaveAccrualRuns, leaveBalanceEntries, leaveTypes, scoped } from '@bos/db';
import {
  addDays,
  capCredit,
  dayCount,
  employedDays,
  fromHundredths,
  isEligible,
  prorate,
  toHundredths,
} from '@bos/people-rules';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { and, desc, eq, gte, isNotNull, isNull, lte, ne, or, sql } from 'drizzle-orm';

import { DB, type Db } from '../../platform/db/db.module';
import { READ_ONLY, withTx, type DbTransaction, type TxScope } from '../../platform/db/tx';
import { kathmanduDay } from '../invoices/invoice-support';
import { LeaveBalancesService } from './leave-balances.service';
import { LEAVE_CLOCK, LeaveConfigService, type PolicyRow } from './leave-config.service';
import { LeaveYearsService } from './leave-years.service';
import { LeaveCaller } from './leave.caller';
import { badRequest, conflict, isBsMonth, leaveDbError } from './leave.rules';

export type AccrualRunRow = typeof leaveAccrualRuns.$inferSelect;

export function toRunDto(row: AccrualRunRow): LeaveAccrualRunDto {
  return {
    id: row.id,
    periodStart: row.periodStart,
    periodEnd: row.periodEnd,
    status: row.status,
    employeesCount: row.employeesCount,
    ranAt: row.ranAt.toISOString(),
    ranBy: row.ranBy,
    createdAt: row.createdAt.toISOString(),
  };
}

@Injectable()
export class LeaveAccrualService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: LeaveCaller,
    private readonly years: LeaveYearsService,
    private readonly balances: LeaveBalancesService,
    private readonly config: LeaveConfigService,
    @Optional()
    @Inject(LEAVE_CLOCK)
    private readonly clock: () => Date = () => new Date(),
  ) {}

  // For the daily step. The caller opens the transaction.

  async runPeriod(
    tx: DbTransaction,
    scope: TxScope,
    start: string,
    end: string,
    ranBy: string | null,
  ): Promise<AccrualRunRow> {
    // 1. The period kind: one whole BS month, or one whole leave year.
    const month = isBsMonth(start, end);
    if (!month) {
      const y = await this.years.findYear(tx, scope, start);
      if (y === null || y.startDate !== start || y.endDate !== end)
        throw badRequest('The period must be one BS month or one whole leave year.');
    }
    const method = month ? 'monthly' : 'upfront_yearly';

    // 3. The year the credits go into (checked before the run row, so a refused run leaves none).
    const year = await this.years.findYear(tx, scope, end);
    if (year === null) throw conflict('Open the leave year of this period first.');
    if (year.status === 'closed') throw conflict('The leave year of this period is closed.');
    const previous = await this.years.findYear(tx, scope, addDays(year.startDate, -1));
    if (previous?.status === 'open')
      throw conflict('Close the preceding leave year before running accrual for this year.');

    // 2. The run row; a second run of the same period waits on its lock here.
    const r = leaveAccrualRuns;
    await tx
      .insert(r)
      .values({ ...scope, periodStart: start, periodEnd: end, ranBy })
      .onConflictDoNothing({ target: [r.tenantId, r.organizationId, r.periodStart, r.periodEnd] });
    const [locked] = await tx
      .select({ id: r.id })
      .from(r)
      .where(scoped(scope).where(r, and(eq(r.periodStart, start), eq(r.periodEnd, end))))
      .for('update');
    if (locked === undefined) throw new Error('runPeriod: the run row is not visible');
    await tx
      .update(r)
      .set({ status: 'running', ranAt: new Date(), ranBy })
      .where(scoped(scope).where(r, eq(r.id, locked.id)));

    // 4. The active types whose rule in force on the last day earns days by this method.
    const types = await tx
      .select({ id: leaveTypes.id })
      .from(leaveTypes)
      .where(scoped(scope).where(leaveTypes, eq(leaveTypes.status, 'active')));
    const earning: { id: string; policy: PolicyRow }[] = [];
    for (const type of types) {
      const p = await this.config.policyInForce(tx, scope, type.id, end);
      if (p !== null && p.accrualMethod === method && p.accrualDays !== null)
        earning.push({ id: type.id, policy: p });
    }

    // 5. The people employed at some point of the period.
    const e = employees;
    const people = await tx
      .select({
        id: e.id,
        joinDate: e.joinDate,
        exitDate: e.exitDate,
        gender: e.gender,
        employmentType: e.employmentType,
      })
      .from(e)
      .where(
        scoped(scope).where(
          e,
          and(
            or(isNull(e.joinDate), lte(e.joinDate, end)),
            or(isNull(e.exitDate), gte(e.exitDate, start)),
            or(ne(e.status, 'exited'), isNotNull(e.exitDate)),
          ),
        ),
      );

    // R-92: expire carry due by the credit date before measuring the balance cap.
    // An upfront credit belongs to the first day; a monthly credit to the last day.
    await this.years.expireCarried(tx, scope, month ? end : start, year.id);

    // 6. The credits.
    const periodDays = dayCount(start, end);
    for (const { id: typeId, policy } of earning) {
      const cap = policy.maxBalanceDays === null ? null : toHundredths(policy.maxBalanceDays);
      for (const person of people) {
        if (!isEligible(policy.eligibility, person, end)) continue;
        let credit = prorate(
          toHundredths(policy.accrualDays!),
          employedDays(person, start, end),
          periodDays,
        );
        const balance = toHundredths(
          await this.balances.balanceOf(tx, scope, person.id, typeId, year.id),
        );
        credit = capCredit(credit, balance, cap);
        if (credit <= 0) continue;
        await this.balances.writeEntry(tx, scope, {
          employeeId: person.id,
          leaveTypeId: typeId,
          leaveYearId: year.id,
          entryKind: 'accrual',
          days: fromHundredths(credit),
          effectiveDate: end,
          sourceType: 'leave_accrual_run',
          sourceId: locked.id,
          createdBy: ranBy,
        });
      }
    }

    // 7. Done: the count of distinct employees with any accrual row of this run.
    const b = leaveBalanceEntries;
    const [counted] = await tx
      .select({ n: sql<number>`count(distinct ${b.employeeId})::int` })
      .from(b)
      .where(
        scoped(scope).where(
          b,
          and(eq(b.sourceType, 'leave_accrual_run'), eq(b.sourceId, locked.id)),
        ),
      );
    const [done] = await tx
      .update(r)
      .set({ status: 'completed', employeesCount: counted?.n ?? 0 })
      .where(scoped(scope).where(r, eq(r.id, locked.id)))
      .returning();
    return done!;
  }

  // Routes.

  async list(): Promise<LeaveAccrualRunDto[]> {
    const { scope, actor } = this.caller.current();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const r = leaveAccrualRuns;
        const rows = await tx
          .select()
          .from(r)
          .where(scoped(scope).where(r))
          .orderBy(desc(r.periodStart), desc(r.ranAt))
          .limit(100);
        return rows.map(toRunDto);
      },
      READ_ONLY,
    );
  }

  async run(body: RunLeaveAccrualBody): Promise<LeaveAccrualRunDto> {
    const { scope, actor, principal } = this.caller.current();
    const today = kathmanduDay(this.clock());
    if (body.periodStart > today)
      throw badRequest('Accrual cannot run for a period that has not started.');
    try {
      return await withTx(this.db, scope, actor, async (tx) =>
        toRunDto(
          await this.runPeriod(tx, scope, body.periodStart, body.periodEnd, principal.userId),
        ),
      );
    } catch (error) {
      throw leaveDbError(error) ?? error;
    }
  }
}
