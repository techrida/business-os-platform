import { Injectable } from '@nestjs/common';

import type { DbTransaction } from '../../../platform/db/tx';
import { ATTENDANCE_CORRECTION_DOCUMENT_TYPE } from '../../access-settings/access-catalogue';
import type { ApprovalSubject } from '../../approvals/requests.service';
import { AttendancePeriodsService } from '../periods/periods.service';

@Injectable()
export class AttendanceCorrectionSubject implements ApprovalSubject {
  readonly documentType = ATTENDANCE_CORRECTION_DOCUMENT_TYPE;

  constructor(private readonly periods: AttendancePeriodsService) {}

  async onStepDecided(
    tx: DbTransaction,
    documentId: string,
    step: { seq: number; stepKey: string; deciderUserId: string; decidedAt: Date },
  ): Promise<void> {
    void tx;
    void documentId;
    void step;
    await Promise.resolve();
    throw new Error('not implemented');
  }

  async onDecided(
    tx: DbTransaction,
    documentId: string,
    outcome: 'approved' | 'returned' | 'rejected',
  ): Promise<void> {
    void tx;
    void documentId;
    void outcome;
    await Promise.resolve();
    throw new Error('not implemented');
  }
}
