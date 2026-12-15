import { Injectable } from '@nestjs/common';

import { AuditService } from '../../../platform/audit/audit.service';
import type { DbTransaction } from '../../../platform/db/tx';
import { PAYROLL_PERIOD_REOPEN_DOCUMENT_TYPE } from '../../access-settings/access-catalogue';
import type { ApprovalSubject } from '../../approvals/requests.service';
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
    void tx;
    void documentId;
    void outcome;
    await Promise.resolve();
    throw new Error('not implemented');
  }

  async onCancelled(tx: DbTransaction, documentId: string, reason: string): Promise<void> {
    void tx;
    void documentId;
    void reason;
    await Promise.resolve();
    throw new Error('not implemented');
  }
}
