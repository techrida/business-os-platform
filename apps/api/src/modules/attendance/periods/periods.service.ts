import { attendancePeriods, scoped } from '@bos/db';
import { bsMonthOfDay, bsMonthRange } from '@bos/locale';
import { Injectable } from '@nestjs/common';
import { and, eq, gte, lte } from 'drizzle-orm';

import type { DbTransaction, TxScope } from '../../../platform/db/tx';
import { daysFrom } from '../shifts/shifts.rules';
import type { PeriodReopenListener } from './period-reopen.ports';
import { periodNotFound } from './periods.rules';

export interface AttendancePeriodRef {
  id: string;
  periodStart: string;
  periodEnd: string;
  bsYear: number;
  bsMonth: number;
  status: 'open' | 'locked';
}

export type AttendancePeriodRow = typeof attendancePeriods.$inferSelect;

@Injectable()
export class AttendancePeriodsService {
  private readonly reopenListeners = new Map<string, PeriodReopenListener>();

  async ensurePeriod(
    tx: DbTransaction,
    scope: TxScope,
    bsYear: number,
    bsMonth: number,
  ): Promise<AttendancePeriodRef> {
    const range = bsMonthRange(bsYear, bsMonth);
    await tx
      .insert(attendancePeriods)
      .values({
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
        periodStart: range.start,
        periodEnd: range.end,
        bsYear,
        bsMonth,
      })
      .onConflictDoNothing();
    const [row] = await tx
      .select()
      .from(attendancePeriods)
      .where(
        scoped(scope).where(
          attendancePeriods,
          and(eq(attendancePeriods.bsYear, bsYear), eq(attendancePeriods.bsMonth, bsMonth)),
        ),
      )
      .limit(1);
    if (row === undefined)
      throw new Error(`attendance period ${bsYear}-${bsMonth} overlaps another period`);
    return this.toRef(row);
  }

  async periodOf(
    tx: DbTransaction,
    scope: TxScope,
    day: string,
  ): Promise<AttendancePeriodRef | null> {
    const { bsYear, bsMonth } = bsMonthOfDay(day);
    const [row] = await tx
      .select()
      .from(attendancePeriods)
      .where(
        scoped(scope).where(
          attendancePeriods,
          and(eq(attendancePeriods.bsYear, bsYear), eq(attendancePeriods.bsMonth, bsMonth)),
        ),
      )
      .limit(1);
    return row === undefined ? null : this.toRef(row);
  }

  async getPeriod(
    tx: DbTransaction,
    scope: TxScope,
    periodId: string,
  ): Promise<AttendancePeriodRef> {
    const [row] = await tx
      .select()
      .from(attendancePeriods)
      .where(scoped(scope).where(attendancePeriods, eq(attendancePeriods.id, periodId)))
      .limit(1);
    if (row === undefined) throw periodNotFound();
    return this.toRef(row);
  }

  async isLocked(tx: DbTransaction, scope: TxScope, day: string): Promise<boolean> {
    return (await this.lockedDays(tx, scope, day, day)).has(day);
  }

  async lockedDays(
    tx: DbTransaction,
    scope: TxScope,
    from: string,
    to: string,
  ): Promise<ReadonlySet<string>> {
    const rows = await tx
      .select({
        periodStart: attendancePeriods.periodStart,
        periodEnd: attendancePeriods.periodEnd,
      })
      .from(attendancePeriods)
      .where(
        scoped(scope).where(
          attendancePeriods,
          and(
            eq(attendancePeriods.status, 'locked'),
            lte(attendancePeriods.periodStart, to),
            gte(attendancePeriods.periodEnd, from),
          ),
        ),
      );
    const out = new Set<string>();
    for (const row of rows) {
      const start = row.periodStart > from ? row.periodStart : from;
      const end = row.periodEnd < to ? row.periodEnd : to;
      for (const day of daysFrom(start, end)) out.add(day);
    }
    return out;
  }

  registerReopenListener(listener: PeriodReopenListener): void {
    if (this.reopenListeners.has(listener.key))
      throw new Error(`period reopen listener already registered: ${listener.key}`);
    this.reopenListeners.set(listener.key, listener);
  }

  listeners(): readonly PeriodReopenListener[] {
    return [...this.reopenListeners.values()];
  }

  private toRef(row: AttendancePeriodRow): AttendancePeriodRef {
    return {
      id: row.id,
      periodStart: row.periodStart,
      periodEnd: row.periodEnd,
      bsYear: row.bsYear,
      bsMonth: row.bsMonth,
      status: row.status,
    };
  }
}
