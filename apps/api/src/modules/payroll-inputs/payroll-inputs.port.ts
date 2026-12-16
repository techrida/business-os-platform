import {
  attendancePeriods,
  expensePaymentHandoffs,
  payrollInputExceptions,
  payrollInputLines,
  payrollInputRegisters,
  scoped,
} from '@bos/db';
import { parseDecimal } from '@bos/money-rules';
import { Injectable } from '@nestjs/common';
import { and, asc, eq, sql } from 'drizzle-orm';

import { AuditService } from '../../platform/audit/audit.service';
import type { DbTransaction } from '../../platform/db/db.module';
import type { TxScope } from '../../platform/db/tx';
import type { AdvancesService } from '../expenses/advances/travel-advances.service';
import {
  badRequest,
  lineNotRecoverable,
  notFound,
  registerConflict,
  registerConsumed,
} from './payroll-inputs.rules';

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
  private recovery: AdvanceRecoveryRecorder | null = null;

  constructor(private readonly audit: AuditService) {}

  /** Called once by PayrollInputsModule.onModuleInit (API process); the worker never registers it. */
  registerAdvanceRecovery(recorder: AdvanceRecoveryRecorder): void {
    if (this.recovery !== null) {
      throw new Error('payroll inputs: advance recovery already registered');
    }
    this.recovery = recorder;
  }

  async getLockedRegister(
    tx: DbTransaction,
    scope: TxScope,
    periodStart: string,
    periodEnd: string,
  ): Promise<LockedRegister | null> {
    const [period] = await tx
      .select({
        id: attendancePeriods.id,
        periodStart: attendancePeriods.periodStart,
        periodEnd: attendancePeriods.periodEnd,
        bsYear: attendancePeriods.bsYear,
        bsMonth: attendancePeriods.bsMonth,
      })
      .from(attendancePeriods)
      .where(
        scoped(scope).where(
          attendancePeriods,
          and(
            eq(attendancePeriods.periodStart, periodStart),
            eq(attendancePeriods.periodEnd, periodEnd),
          ),
        ),
      )
      .limit(1);
    if (period === undefined) return null;
    const [reg] = await tx
      .select()
      .from(payrollInputRegisters)
      .where(
        scoped(scope).where(
          payrollInputRegisters,
          and(
            eq(payrollInputRegisters.periodId, period.id),
            eq(payrollInputRegisters.status, 'locked'),
          ),
        ),
      )
      .limit(1);
    if (reg === undefined) return null;
    const lineRows = await tx
      .select({
        id: payrollInputLines.id,
        employeeId: payrollInputLines.employeeId,
        kind: payrollInputLines.kind,
        unit: payrollInputLines.unit,
        quantity: payrollInputLines.quantity,
        amountNpr: payrollInputLines.amountNpr,
        sourceType: payrollInputLines.sourceType,
        sourceId: payrollInputLines.sourceId,
        note: payrollInputLines.note,
      })
      .from(payrollInputLines)
      .where(scoped(scope).where(payrollInputLines, eq(payrollInputLines.registerId, reg.id)))
      .orderBy(
        asc(payrollInputLines.employeeId),
        asc(payrollInputLines.kind),
        asc(payrollInputLines.sourceId),
      );
    const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
    const lines: LockedRegisterLine[] = lineRows
      .map((row) => ({
        id: row.id,
        employeeId: row.employeeId,
        kind: row.kind,
        unit: row.unit,
        quantity: row.quantity,
        amountNpr: row.amountNpr,
        sourceType: row.sourceType,
        sourceId: row.sourceId,
        note: row.note,
      }))
      .sort(
        (a, b) =>
          compare(a.employeeId, b.employeeId) ||
          compare(a.kind, b.kind) ||
          compare(a.sourceId ?? '', b.sourceId ?? ''),
      );
    const exceptionRows = await tx
      .select()
      .from(payrollInputExceptions)
      .where(
        scoped(scope).where(payrollInputExceptions, eq(payrollInputExceptions.registerId, reg.id)),
      )
      .orderBy(
        asc(payrollInputExceptions.code),
        sql`${payrollInputExceptions.employeeId} asc nulls first`,
      );
    if (reg.lockedAt === null || reg.sourceDigest === null) {
      throw new Error('payroll inputs: a locked register must have locked_at and source_digest');
    }
    return {
      id: reg.id,
      periodId: period.id,
      periodStart: period.periodStart,
      periodEnd: period.periodEnd,
      bsYear: period.bsYear,
      bsMonth: period.bsMonth,
      versionNo: reg.versionNo,
      lockedAt: reg.lockedAt,
      sourceDigest: reg.sourceDigest,
      consumedRefId: reg.consumedRefId,
      lines,
      exceptions: exceptionRows.map((row) => ({
        employeeId: row.employeeId,
        code: row.code,
        severity: row.severity,
        detail: row.detail,
        waived: row.waivedBy !== null,
        waiveReason: row.waiveReason,
      })),
    };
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

  async markRecovered(
    tx: DbTransaction,
    scope: TxScope,
    lineId: string,
    amountNpr: string,
  ): Promise<void> {
    const [line] = await tx
      .select({
        id: payrollInputLines.id,
        kind: payrollInputLines.kind,
        amountNpr: payrollInputLines.amountNpr,
        sourceId: payrollInputLines.sourceId,
        registerId: payrollInputLines.registerId,
        sourceSnapshot: payrollInputLines.sourceSnapshot,
      })
      .from(payrollInputLines)
      .where(scoped(scope).where(payrollInputLines, eq(payrollInputLines.id, lineId)))
      .limit(1);
    if (line === undefined) throw notFound('Payroll input line');
    if (line.kind !== 'advance_recovery' || line.sourceId === null) throw lineNotRecoverable();
    const [reg] = await tx
      .select()
      .from(payrollInputRegisters)
      .where(
        scoped(scope).where(payrollInputRegisters, eq(payrollInputRegisters.id, line.registerId)),
      )
      .limit(1);
    if (reg === undefined) throw notFound('Payroll register');
    if (reg.status !== 'locked') {
      throw registerConflict('Only a line of a locked register can be recovered.');
    }
    const amount = parseDecimal(amountNpr);
    const lineAmount = parseDecimal(line.amountNpr ?? '0');
    if (!amount.gt(0) || amount.gt(lineAmount)) {
      throw badRequest('The recovered amount must be above zero and at most the line amount.');
    }
    const snapshot = line.sourceSnapshot as { advanceId?: unknown };
    let advanceId: string;
    if (typeof snapshot.advanceId === 'string') {
      advanceId = snapshot.advanceId;
    } else {
      const [handoff] = await tx
        .select({ sourceId: expensePaymentHandoffs.sourceId })
        .from(expensePaymentHandoffs)
        .where(
          scoped(scope).where(expensePaymentHandoffs, eq(expensePaymentHandoffs.id, line.sourceId)),
        )
        .limit(1);
      if (handoff === undefined) throw notFound('Payment handoff');
      advanceId = handoff.sourceId;
    }
    const [period] = await tx
      .select({ periodEnd: attendancePeriods.periodEnd })
      .from(attendancePeriods)
      .where(scoped(scope).where(attendancePeriods, eq(attendancePeriods.id, reg.periodId)))
      .limit(1);
    if (period === undefined) throw notFound('Attendance period');
    if (this.recovery === null) {
      throw new Error('payroll inputs: advance recovery is not registered in this process');
    }
    await this.recovery.recordPayrollRecovery(tx, scope, {
      advanceId,
      payrollInputLineId: line.id,
      amountNpr,
      entryDate: period.periodEnd,
    });
  }
}
