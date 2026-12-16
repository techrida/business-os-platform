import { payrollInputRegisters, scoped } from '@bos/db';
import { Inject, Injectable } from '@nestjs/common';
import { and, eq, sql } from 'drizzle-orm';

import type { DbTransaction, TxScope } from '../../platform/db/tx';
import { actorUuid, readTxContext } from '../../platform/documents/tx-context';
import type {
  PeriodReopenListener,
  PeriodReopenScope,
} from '../attendance/periods/period-reopen.ports';
import { REGISTER_REOPEN_LISTENER_KEY, registerConsumed } from './payroll-inputs.rules';
import { PAYROLL_RUN_STATUS_PORT, type PayrollRunStatusPort } from './payroll-run-status.port';

@Injectable()
export class RegisterReopenListener implements PeriodReopenListener {
  readonly key = REGISTER_REOPEN_LISTENER_KEY;
  constructor(@Inject(PAYROLL_RUN_STATUS_PORT) private readonly runStatus: PayrollRunStatusPort) {}

  async canReopen(
    tx: DbTransaction,
    scope: TxScope,
    periodId: string,
    _reopenScope: PeriodReopenScope,
  ): Promise<{ ok: true } | { ok: false; code: string; message: string }> {
    const [reg] = await tx
      .select()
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
    if (reg === undefined) return { ok: true };
    if (
      reg.consumedRefId !== null &&
      (await this.runStatus.isRunLocked(tx, scope, reg.consumedRefId))
    ) {
      const response = registerConsumed().getResponse() as { message: string };
      return { ok: false, code: 'register_consumed', message: response.message };
    }
    return { ok: true };
  }

  async onReopened(
    tx: DbTransaction,
    scope: TxScope,
    periodId: string,
    _reopenScope: PeriodReopenScope,
    reason: string,
  ): Promise<void> {
    const [reg] = await tx
      .select()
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
      .for('update');
    if (reg === undefined) return;
    await tx
      .update(payrollInputRegisters)
      .set({
        status: 'superseded',
        reopenReason: reason,
        version: sql`${payrollInputRegisters.version} + 1`,
        updatedAt: new Date(),
      })
      .where(scoped(scope).where(payrollInputRegisters, eq(payrollInputRegisters.id, reg.id)));
    const ctx = await readTxContext(tx);
    const builtBy = actorUuid(ctx) ?? reg.builtBy;
    await tx.insert(payrollInputRegisters).values({
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
      periodId,
      versionNo: reg.versionNo + 1,
      builtBy,
    });
  }
}
