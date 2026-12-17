import { attendanceCorrections, scoped } from '@bos/db';
import { Injectable } from '@nestjs/common';
import { eq, sql, type SQL } from 'drizzle-orm';

import type { DbTransaction, TxScope } from '../../../platform/db/tx';
import { readTxContext } from '../../../platform/documents/tx-context';
import { ATTENDANCE_CORRECTION_DOCUMENT_TYPE } from '../../access-settings/access-catalogue';
import type { ApprovalSubject } from '../../approvals/requests.service';
import { enqueueAttendanceRecalc } from '../../employees/attendance-recalc';
import { AttendancePeriodsService } from '../periods/periods.service';
import {
  CORRECTION_OPEN,
  correctionStatusInvalid,
  periodLockedSinceSubmit,
} from './corrections.rules';

type CorrectionSet = Omit<Partial<typeof attendanceCorrections.$inferInsert>, 'version'> & {
  version?: number | SQL;
};

@Injectable()
export class AttendanceCorrectionSubject implements ApprovalSubject {
  readonly documentType = ATTENDANCE_CORRECTION_DOCUMENT_TYPE;

  constructor(private readonly periods: AttendancePeriodsService) {}

  private async lockRow(tx: DbTransaction, scope: TxScope, documentId: string) {
    const [row] = await tx
      .select()
      .from(attendanceCorrections)
      .where(scoped(scope).where(attendanceCorrections, eq(attendanceCorrections.id, documentId)))
      .for('update');
    if (row === undefined) throw correctionStatusInvalid();
    return row;
  }

  private bumpRow(
    tx: DbTransaction,
    scope: TxScope,
    documentId: string,
    now: Date,
    set: CorrectionSet,
  ) {
    return tx
      .update(attendanceCorrections)
      .set({ ...set, version: sql`${attendanceCorrections.version} + 1`, updatedAt: now })
      .where(scoped(scope).where(attendanceCorrections, eq(attendanceCorrections.id, documentId)));
  }

  async onStepDecided(
    tx: DbTransaction,
    documentId: string,
    step: { seq: number; stepKey: string; deciderUserId: string; decidedAt: Date },
  ): Promise<void> {
    const { scope } = await readTxContext(tx);
    const row = await this.lockRow(tx, scope, documentId);
    if (step.stepKey === 'line_manager' && row.status === 'submitted') {
      await this.bumpRow(tx, scope, documentId, new Date(), { status: 'manager_approved' });
    }
  }

  async onDecided(
    tx: DbTransaction,
    documentId: string,
    outcome: 'approved' | 'returned' | 'rejected',
  ): Promise<void> {
    const { scope } = await readTxContext(tx);
    const row = await this.lockRow(tx, scope, documentId);
    if (!CORRECTION_OPEN.includes(row.status)) throw correctionStatusInvalid();
    const now = new Date();
    if (outcome === 'approved') {
      const lockedNow = await this.periods.isLocked(tx, scope, row.workDate);
      if (!row.lockedPeriod && lockedNow) throw periodLockedSinceSubmit();
      await this.bumpRow(tx, scope, documentId, now, {
        status: 'approved',
        lockedPeriod: lockedNow,
        appliedAt: now,
        decidedAt: now,
      });
      if (!lockedNow) {
        await enqueueAttendanceRecalc(
          tx,
          scope,
          [{ employeeId: row.employeeId, workDate: row.workDate }],
          'correction',
        );
      }
      return;
    }
    await this.bumpRow(tx, scope, documentId, now, {
      status: outcome,
      ...(outcome === 'rejected' ? { decidedAt: now } : {}),
    });
  }
}
