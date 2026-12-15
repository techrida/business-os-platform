import { attendancePeriods } from '@bos/db';
import { Injectable } from '@nestjs/common';

import type { DbTransaction, TxScope } from '../../../platform/db/tx';
import type { PeriodReopenListener } from './period-reopen.ports';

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
    void tx;
    void scope;
    void bsYear;
    void bsMonth;
    await Promise.resolve();
    throw new Error('not implemented');
  }

  async periodOf(
    tx: DbTransaction,
    scope: TxScope,
    day: string,
  ): Promise<AttendancePeriodRef | null> {
    void tx;
    void scope;
    void day;
    await Promise.resolve();
    throw new Error('not implemented');
  }

  async getPeriod(
    tx: DbTransaction,
    scope: TxScope,
    periodId: string,
  ): Promise<AttendancePeriodRef> {
    void tx;
    void scope;
    void periodId;
    await Promise.resolve();
    throw new Error('not implemented');
  }

  async isLocked(tx: DbTransaction, scope: TxScope, day: string): Promise<boolean> {
    void tx;
    void scope;
    void day;
    await Promise.resolve();
    throw new Error('not implemented');
  }

  async lockedDays(
    tx: DbTransaction,
    scope: TxScope,
    from: string,
    to: string,
  ): Promise<ReadonlySet<string>> {
    void tx;
    void scope;
    void from;
    void to;
    await Promise.resolve();
    throw new Error('not implemented');
  }

  registerReopenListener(listener: PeriodReopenListener): void {
    if (this.reopenListeners.has(listener.key))
      throw new Error(`period reopen listener already registered: ${listener.key}`);
    this.reopenListeners.set(listener.key, listener);
  }

  listeners(): readonly PeriodReopenListener[] {
    return [...this.reopenListeners.values()];
  }
}
