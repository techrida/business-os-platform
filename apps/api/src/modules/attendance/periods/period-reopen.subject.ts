import { PeriodReopenFactsSchema, PeriodReopenSnapshotSchema } from '@bos/contracts';
import { approvalRequests, attendanceDays, attendancePeriods, scoped } from '@bos/db';
import { Injectable } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';

import { AuditService } from '../../../platform/audit/audit.service';
import type { DbTransaction } from '../../../platform/db/tx';
import { readTxContext } from '../../../platform/documents/tx-context';
import { PAYROLL_PERIOD_REOPEN_DOCUMENT_TYPE } from '../../access-settings/access-catalogue';
import type { ApprovalSubject } from '../../approvals/requests.service';
import { periodNotFound } from './periods.rules';
import { AttendancePeriodsService } from './periods.service';

@Injectable()
export class PeriodReopenSubject implements ApprovalSubject {
  readonly documentType = PAYROLL_PERIOD_REOPEN_DOCUMENT_TYPE;

  constructor(
    private readonly periods: AttendancePeriodsService,
    private readonly audit: AuditService,
  ) {}

  async onDecided(
    tx: DbTransaction,
    documentId: string,
    outcome: 'approved' | 'returned' | 'rejected',
  ): Promise<void> {
    const { scope } = await readTxContext(tx);
    const [row] = await tx
      .select()
      .from(attendancePeriods)
      .where(scoped(scope).where(attendancePeriods, eq(attendancePeriods.id, documentId)))
      .for('update');
    if (row === undefined) throw periodNotFound();
    if (row.reopenRequestId === null)
      throw new Error('payroll period reopen decided with no open request on the period');
    const [request] = await tx
      .select({ facts: approvalRequests.facts, snapshot: approvalRequests.snapshot })
      .from(approvalRequests)
      .where(scoped(scope).where(approvalRequests, eq(approvalRequests.id, row.reopenRequestId)));
    if (request === undefined) throw new Error('payroll period reopen request vanished');
    const facts = PeriodReopenFactsSchema.parse(request.facts);
    const reason = PeriodReopenSnapshotSchema.parse(request.snapshot).reason;
    const now = new Date();
    const wherePeriod = scoped(scope).where(
      attendancePeriods,
      eq(attendancePeriods.id, documentId),
    );
    if (outcome === 'approved' && facts.scope === 'period_and_register') {
      await tx
        .update(attendancePeriods)
        .set({
          status: 'open',
          lockedAt: null,
          lockedBy: null,
          reopenRequestId: null,
          version: sql`${attendancePeriods.version} + 1`,
          updatedAt: now,
        })
        .where(wherePeriod);
      await tx
        .update(attendanceDays)
        .set({ periodId: null })
        .where(scoped(scope).where(attendanceDays, eq(attendanceDays.periodId, documentId)));
      for (const listener of this.periods.listeners()) {
        await listener.onReopened(tx, scope, documentId, 'period_and_register', reason);
      }
      await this.audit.record(tx, {
        action: 'attendance.period.reopened',
        entityType: 'attendance_periods',
        entityId: documentId,
        meta: { scope: 'period_and_register' },
      });
      return;
    }
    if (outcome === 'approved' && facts.scope === 'register_only') {
      await tx
        .update(attendancePeriods)
        .set({
          reopenRequestId: null,
          version: sql`${attendancePeriods.version} + 1`,
          updatedAt: now,
        })
        .where(wherePeriod);
      for (const listener of this.periods.listeners()) {
        await listener.onReopened(tx, scope, documentId, 'register_only', reason);
      }
      await this.audit.record(tx, {
        action: 'attendance.period.reopened',
        entityType: 'attendance_periods',
        entityId: documentId,
        meta: { scope: 'register_only' },
      });
      return;
    }
    if (outcome === 'returned' || outcome === 'rejected') {
      await tx
        .update(attendancePeriods)
        .set({
          reopenRequestId: null,
          version: sql`${attendancePeriods.version} + 1`,
          updatedAt: now,
        })
        .where(wherePeriod);
    }
  }

  async onCancelled(tx: DbTransaction, documentId: string, reason: string): Promise<void> {
    void reason;
    const { scope } = await readTxContext(tx);
    const [row] = await tx
      .select()
      .from(attendancePeriods)
      .where(scoped(scope).where(attendancePeriods, eq(attendancePeriods.id, documentId)))
      .for('update');
    if (row === undefined) throw periodNotFound();
    if (row.reopenRequestId !== null) {
      await tx
        .update(attendancePeriods)
        .set({
          reopenRequestId: null,
          version: sql`${attendancePeriods.version} + 1`,
          updatedAt: new Date(),
        })
        .where(scoped(scope).where(attendancePeriods, eq(attendancePeriods.id, documentId)));
    }
  }
}
