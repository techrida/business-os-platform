import { GL_MANUAL_JOURNAL_DOCUMENT_TYPE } from '@bos/contracts';

import type { DbTransaction } from '../../../platform/db/db.module';
import type { ApprovalSubject } from '../../approvals/requests.service';
import { GlManualJournalsService } from './gl-manual-journals.service';

export class GlManualJournalSubject implements ApprovalSubject {
  readonly documentType = GL_MANUAL_JOURNAL_DOCUMENT_TYPE;

  constructor(private readonly journals: GlManualJournalsService) {}

  async onDecided(
    tx: DbTransaction,
    documentId: string,
    outcome: 'approved' | 'returned' | 'rejected',
  ): Promise<void> {
    await this.journals.decide(tx, documentId, outcome);
  }
}
