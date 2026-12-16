import { payrollInputRegisters, scoped } from '@bos/db';
import { Injectable } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';

import { AuditService } from '../../platform/audit/audit.service';
import type { DbTransaction } from '../../platform/db/db.module';
import type { TxScope } from '../../platform/db/tx';
import { notFound, registerConflict, registerConsumed } from './payroll-inputs.rules';
import type { AdvancesService } from '../expenses/advances/travel-advances.service';

export interface LockedRegisterLine {
  id: string;
  employeeId: string;
  kind: string;
  unit: 'days' | 'minutes' | 'npr';
  quantity: string | null;
  amountNpr: string | null;
  sourceType: string;
  sourceId: string | null;
  note: string | null;
}

export interface LockedRegister {
  id: string;
  periodId: string;
  periodStart: string;
  periodEnd: string;
  bsYear: number;
  bsMonth: number;
  versionNo: number;
  lockedAt: Date;
  sourceDigest: string;
  consumedRefId: string | null;
  lines: LockedRegisterLine[];
  exceptions: {
    employeeId: string | null;
    code: string;
    severity: 'blocker' | 'warning';
    detail: string;
    waived: boolean;
    waiveReason: string | null;
  }[];
}

/** AdvancesService (H16) as the port needs it; a type-only import keeps ExpensesModule out of PayrollInputsCoreModule. */
export type AdvanceRecoveryRecorder = Pick<AdvancesService, 'recordPayrollRecovery'>;

@Injectable()
export class PayrollInputsPort {
  constructor(private readonly audit: AuditService) {}

  /** Called once by PayrollInputsModule.onModuleInit (API process); the worker never registers it. */
  registerAdvanceRecovery(recorder: AdvanceRecoveryRecorder): void {
    void recorder;
    throw new Error('not implemented');
  }

  getLockedRegister(
    tx: DbTransaction,
    scope: TxScope,
    periodStart: string,
    periodEnd: string,
  ): Promise<LockedRegister | null> {
    void tx;
    void scope;
    void periodStart;
    void periodEnd;
    void this.audit;
    throw new Error('not implemented');
  }

  async markConsumed(
    tx: DbTransaction,
    scope: TxScope,
    registerId: string,
    financeRefId: string,
  ): Promise<void> {
    const [reg] = await tx
      .select()
      .from(payrollInputRegisters)
      .where(scoped(scope).where(payrollInputRegisters, eq(payrollInputRegisters.id, registerId)))
      .for('update');
    if (reg === undefined) throw notFound('Payroll register');
    if (reg.status !== 'locked') {
      throw registerConflict('Only a locked register can be used by payroll.');
    }
    if (reg.consumedRefId === financeRefId) return;
    if (reg.consumedRefId !== null) throw registerConsumed();
    const now = new Date();
    await tx
      .update(payrollInputRegisters)
      .set({
        consumedRefId: financeRefId,
        consumedAt: now,
        version: sql`${payrollInputRegisters.version} + 1`,
        updatedAt: now,
      })
      .where(scoped(scope).where(payrollInputRegisters, eq(payrollInputRegisters.id, registerId)));
    await this.audit.record(tx, {
      action: 'payroll_input.register.consumed',
      entityType: 'payroll_input_registers',
      entityId: registerId,
      meta: { financeRefId },
    });
  }

  markRecovered(
    tx: DbTransaction,
    scope: TxScope,
    lineId: string,
    amountNpr: string,
  ): Promise<void> {
    void tx;
    void scope;
    void lineId;
    void amountNpr;
    throw new Error('not implemented');
  }
}
