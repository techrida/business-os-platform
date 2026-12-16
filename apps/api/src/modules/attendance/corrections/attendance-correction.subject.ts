import { attendanceCorrections, scoped } from '@bos/db';
import { Injectable } from '@nestjs/common';
import { eq, sql, type SQL } from 'drizzle-orm';

import type { DbTransaction } from '../../../platform/db/tx';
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

@Injectable()
export class AttendanceCorrectionSubject implements ApprovalSubject {
  readonly documentType = ATTENDANCE_CORRECTION_DOCUMENT_TYPE;

  constructor(private readonly periods: AttendancePeriodsService) {}

  async onStepDecided(
    tx: DbTransaction,
    documentId: string,
    step: { seq: number; stepKey: string; deciderUserId: string; decidedAt: Date },
  ): Promise<void> {
    const { scope } = await readTxContext(tx);
    const [row] = await tx
      .select()
      .from(attendanceCorrections)
      .where(scoped(scope).where(attendanceCorrections, eq(attendanceCorrections.id, documentId)))
      .for('update');
    if (row === undefined) throw correctionStatusInvalid();
    const now = new Date();
    if (step.stepKey === 'line_manager' && row.status === 'submitted') {
      await tx
        .update(attendanceCorrections)
        .set({
          status: 'manager_approved',
          version: sql`${attendanceCorrections.version} + 1`,
          updatedAt: now,
        })
        .where(
          scoped(scope).where(attendanceCorrections, eq(attendanceCorrections.id, documentId)),
        );
    }
  }

  async onDecided(
    tx: DbTransaction,
    documentId: string,
    outcome: 'approved' | 'returned' | 'rejected',
  ): Promise<void> {
    const { scope } = await readTxContext(tx);
    const [row] = await tx
      .select()
      .from(attendanceCorrections)
      .where(scoped(scope).where(attendanceCorrections, eq(attendanceCorrections.id, documentId)))
      .for('update');
    if (row === undefined) throw correctionStatusInvalid();
    const now = new Date();
    type CorrectionSet = Omit<Partial<typeof attendanceCorrections.$inferInsert>, 'version'> & {
      version?: number | SQL;
    };
    const lock = (set: CorrectionSet) =>
      tx
        .update(attendanceCorrections)
        .set(set)
        .where(
          scoped(scope).where(attendanceCorrections, eq(attendanceCorrections.id, documentId)),
        );
    if (outcome === 'approved') {
      if (!CORRECTION_OPEN.includes(row.status)) throw correctionStatusInvalid();
      const lockedNow = await this.periods.isLocked(tx, scope, row.workDate);
      if (!row.lockedPeriod && lockedNow) throw periodLockedSinceSubmit();
      await lock({
        status: 'approved',
        lockedPeriod: lockedNow,
        appliedAt: now,
        decidedAt: now,
        version: sql`${attendanceCorrections.version} + 1`,
        updatedAt: now,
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
    if (!CORRECTION_OPEN.includes(row.status)) throw correctionStatusInvalid();
    if (outcome === 'returned') {
      await lock({
        status: 'returned',
        version: sql`${attendanceCorrections.version} + 1`,
        updatedAt: now,
      });
    } else {
      await lock({
        status: 'rejected',
        decidedAt: now,
        version: sql`${attendanceCorrections.version} + 1`,
        updatedAt: now,
      });
    }
  }
}
