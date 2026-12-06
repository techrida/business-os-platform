// The two leave steps of the people.daily job (P7 unit H11). They take tx, scope and day from PeopleDailyService and
// read no clock and no request store, so they stay worker-safe. They never throw for a business reason: a throw rolls
// back the entity's whole daily run.
import { leaveAccrualRuns, leaveTypes, scoped } from '@bos/db';
import { bsMonthOfDay, bsMonthRange } from '@bos/locale';
import { Logger } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';

import type { DbTransaction, TxScope } from '../../platform/db/tx';
import type { PeopleDailyStep } from '../employees/people-daily.service';
import type { LeaveAccrualService } from './leave-accrual.service';
import type { LeaveConfigService } from './leave-config.service';
import type { LeaveYearsService } from './leave-years.service';

const logger = new Logger('LeaveDaily');

/** True when an active type has a rule in force on `day` that earns days by `method`. */
async function anyEarning(
  tx: DbTransaction,
  scope: TxScope,
  config: LeaveConfigService,
  method: 'monthly' | 'upfront_yearly',
  day: string,
): Promise<boolean> {
  const types = await tx
    .select({ id: leaveTypes.id })
    .from(leaveTypes)
    .where(scoped(scope).where(leaveTypes, eq(leaveTypes.status, 'active')));
  for (const type of types) {
    const p = await config.policyInForce(tx, scope, type.id, day);
    if (p !== null && p.accrualMethod === method && p.accrualDays !== null) return true;
  }
  return false;
}

/** True when a completed run of exactly [start, end] exists. */
async function completed(
  tx: DbTransaction,
  scope: TxScope,
  start: string,
  end: string,
): Promise<boolean> {
  const r = leaveAccrualRuns;
  const [row] = await tx
    .select({ id: r.id })
    .from(r)
    .where(
      scoped(scope).where(
        r,
        and(eq(r.periodStart, start), eq(r.periodEnd, end), eq(r.status, 'completed')),
      ),
    )
    .limit(1);
  return row !== undefined;
}

export function leaveAccrualStep(
  config: LeaveConfigService,
  accrual: LeaveAccrualService,
  years: LeaveYearsService,
): PeopleDailyStep {
  /** One run in a savepoint: a refusal is logged and skipped, and the rest of the daily run goes on. */
  const runInSavepoint = async (
    tx: DbTransaction,
    scope: TxScope,
    start: string,
    end: string,
  ): Promise<number> => {
    try {
      await tx.transaction(async (tx2) => {
        await accrual.runPeriod(tx2, scope, start, end, null);
      });
      return 1;
    } catch (error) {
      logger.warn(
        `leave.accrual skipped ${start}..${end}: ${error instanceof Error ? error.message : String(error)}`,
      );
      return 0;
    }
  };

  return {
    key: 'leave.accrual',
    order: 50,
    run: async (tx, scope, day) => {
      await config.ensureDefaultLeaveTypes(tx, scope);
      let runs = 0;

      // The BS month before `day`, unless it already has a completed run.
      const { bsYear, bsMonth } = bsMonthOfDay(day);
      const prev = bsMonth === 1 ? bsMonthRange(bsYear - 1, 12) : bsMonthRange(bsYear, bsMonth - 1);
      const monthYear = await years.findYear(tx, scope, prev.end);
      if (
        monthYear !== null &&
        monthYear.status === 'open' &&
        (await anyEarning(tx, scope, config, 'monthly', prev.end)) &&
        !(await completed(tx, scope, prev.start, prev.end))
      )
        runs += await runInSavepoint(tx, scope, prev.start, prev.end);

      // The current leave year, credited up front once.
      const y = await years.findYear(tx, scope, day);
      if (
        y !== null &&
        y.status === 'open' &&
        (await anyEarning(tx, scope, config, 'upfront_yearly', y.endDate)) &&
        !(await completed(tx, scope, y.startDate, y.endDate))
      )
        runs += await runInSavepoint(tx, scope, y.startDate, y.endDate);

      return runs;
    },
  };
}

export function leaveYearCloseStep(years: LeaveYearsService): PeopleDailyStep {
  return {
    key: 'leave.year_close',
    order: 60,
    run: async (tx, scope, day) =>
      (await years.closeEnded(tx, scope, day)) + (await years.expireCarried(tx, scope, day)),
  };
}
