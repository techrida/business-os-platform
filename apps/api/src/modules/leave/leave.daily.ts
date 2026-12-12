// The two leave steps of the people.daily job (P7 unit H11). They take tx, scope and day from PeopleDailyService and
// read no clock and no request store, so they stay worker-safe. They never throw for a business reason: a throw rolls
// back the entity's whole daily run.
import { leaveYears, scoped } from '@bos/db';
import { bsMonthOfDay, bsMonthRange } from '@bos/locale';
import { addDays } from '@bos/people-rules';
import { Logger } from '@nestjs/common';
import { and, asc, eq, lt } from 'drizzle-orm';

import type { DbTransaction, TxScope } from '../../platform/db/tx';
import type { PeopleDailyStep } from '../employees/people-daily.service';
import {
  anyEarning,
  completed,
  finalMonthlyPeriod,
  monthlyAccrualOutstanding,
} from './leave-accrual-periods';
import type { LeaveAccrualService } from './leave-accrual.service';
import type { LeaveConfigService } from './leave-config.service';
import type { LeaveYearsService } from './leave-years.service';

const logger = new Logger('LeaveDaily');
// Both steps run for one entity/day in the same transaction. Record early carry/expiry
// writes under the year-close step, not as accrual runs. Failed transactions leave no job detail.
const earlyClosureWrites = new WeakMap<DbTransaction, number>();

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
      let closedWrites = 0;

      // Retry final monthly periods of ended open years first, even when that BS month is no longer the previous one.
      const ended = await tx
        .select()
        .from(leaveYears)
        .where(
          scoped(scope).where(
            leaveYears,
            and(eq(leaveYears.status, 'open'), lt(leaveYears.endDate, day)),
          ),
        )
        .orderBy(asc(leaveYears.startDate));
      const attempted = new Set<string>();
      const predecessorOpen = async (year: { startDate: string }): Promise<boolean> =>
        (await years.findYear(tx, scope, addDays(year.startDate, -1)))?.status === 'open';
      for (const year of ended) {
        const current = await years.findYear(tx, scope, year.endDate);
        if (current?.status !== 'open' || (await predecessorOpen(current))) continue;
        const period = finalMonthlyPeriod(current);
        if (period !== null && (await monthlyAccrualOutstanding(tx, scope, config, period))) {
          attempted.add(period.end);
          runs += await runInSavepoint(tx, scope, period.start, period.end);
        }
        // Settle carry before the successor's cap is calculated. The year-close step
        // still sweeps any remaining closures and due expiries.
        closedWrites += await years.closeEnded(tx, scope, day);
      }

      // The BS month before `day`, unless already completed or attempted above.
      const { bsYear, bsMonth } = bsMonthOfDay(day);
      const prev = bsMonth === 1 ? bsMonthRange(bsYear - 1, 12) : bsMonthRange(bsYear, bsMonth - 1);
      const monthYear = await years.findYear(tx, scope, prev.end);
      if (
        monthYear !== null &&
        monthYear.status === 'open' &&
        !(await predecessorOpen(monthYear)) &&
        !attempted.has(prev.end) &&
        (await monthlyAccrualOutstanding(tx, scope, config, prev))
      )
        runs += await runInSavepoint(tx, scope, prev.start, prev.end);

      // The current leave year, credited up front once.
      const y = await years.findYear(tx, scope, day);
      if (
        y !== null &&
        y.status === 'open' &&
        !(await predecessorOpen(y)) &&
        (await anyEarning(tx, scope, config, 'upfront_yearly', y.endDate)) &&
        !(await completed(tx, scope, y.startDate, y.endDate))
      )
        runs += await runInSavepoint(tx, scope, y.startDate, y.endDate);

      earlyClosureWrites.set(tx, closedWrites);
      return runs;
    },
  };
}

export function leaveYearCloseStep(years: LeaveYearsService): PeopleDailyStep {
  return {
    key: 'leave.year_close',
    order: 60,
    run: async (tx, scope, day) => {
      const early = earlyClosureWrites.get(tx) ?? 0;
      earlyClosureWrites.delete(tx);
      return (
        early +
        (await years.closeEnded(tx, scope, day)) +
        (await years.expireCarried(tx, scope, day))
      );
    },
  };
}
