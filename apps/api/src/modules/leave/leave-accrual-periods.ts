// Shared period checks used by accrual and year closure (R-92).
import { leaveAccrualRuns, leaveTypes, scoped } from '@bos/db';
import { bsMonthOfDay, bsMonthRange } from '@bos/locale';
import { and, eq } from 'drizzle-orm';

import type { DbTransaction, TxScope } from '../../platform/db/tx';
import type { LeaveConfigService } from './leave-config.service';

/** True when an active type has a rule in force on `day` that earns days by `method`. */
export async function anyEarning(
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
export async function completed(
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

/** The last complete BS month ending in this leave year, if any. */
export function finalMonthlyPeriod(year: {
  startDate: string;
  endDate: string;
}): { start: string; end: string } | null {
  try {
    const { bsYear, bsMonth } = bsMonthOfDay(year.endDate);
    const month = bsMonthRange(bsYear, bsMonth);
    const last =
      month.end <= year.endDate
        ? month
        : bsMonth === 1
          ? bsMonthRange(bsYear - 1, 12)
          : bsMonthRange(bsYear, bsMonth - 1);
    return last.end >= year.startDate ? last : null;
  } catch (error) {
    // Records saved before date validation may predate the supported BS calendar.
    // No supported final monthly period exists for such a year.
    if (error instanceof RangeError) return null;
    throw error;
  }
}

export async function monthlyAccrualOutstanding(
  tx: DbTransaction,
  scope: TxScope,
  config: LeaveConfigService,
  period: { start: string; end: string },
): Promise<boolean> {
  return (
    (await anyEarning(tx, scope, config, 'monthly', period.end)) &&
    !(await completed(tx, scope, period.start, period.end))
  );
}
