// The hook other units use to take part in reopening a locked attendance period (P7 H22). H23 registers the
// payroll-input register's listener. Registry pattern A12: AttendancePeriodsService.registerReopenListener.
import type { DbTransaction, TxScope } from '../../../platform/db/tx';

export type PeriodReopenScope = 'period_and_register' | 'register_only';

export interface PeriodReopenListener {
  key: string;
  canReopen(
    tx: DbTransaction,
    scope: TxScope,
    periodId: string,
    reopenScope: PeriodReopenScope,
  ): Promise<{ ok: true } | { ok: false; code: string; message: string }>;
  onReopened(
    tx: DbTransaction,
    scope: TxScope,
    periodId: string,
    reopenScope: PeriodReopenScope,
    reason: string,
  ): Promise<void>;
}
