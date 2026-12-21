import { GL_PERIOD_REOPEN_DOCUMENT_TYPE } from '@bos/contracts';

import type { DbTransaction } from '../../../platform/db/db.module';
import type { ApprovalSubject } from '../../approvals/requests.service';
import { GlPeriodsService } from './gl-periods.service';

export class GlPeriodReopenSubject implements ApprovalSubject {
  readonly documentType = GL_PERIOD_REOPEN_DOCUMENT_TYPE;

  constructor(private readonly periods: GlPeriodsService) {}

  async onDecided(
    tx: DbTransaction,
    documentId: string,
    outcome: 'approved' | 'returned' | 'rejected',
    decision: { requestId: string; snapshot: unknown },
  ): Promise<void> {
    if (outcome === 'approved') await this.periods.approveReopen(tx, documentId, decision);
  }
}
