import type { DbTransaction } from '../../platform/db/db.module';
import type { ApprovalSubject } from '../approvals/requests.service';
import { FxRateCorrectionsService } from './fx-rate-corrections.service';
import { FX_RATE_CORRECTION_DOCUMENT_TYPE } from './fx-rules';

export class FxRateCorrectionSubject implements ApprovalSubject {
  readonly documentType = FX_RATE_CORRECTION_DOCUMENT_TYPE;

  constructor(private readonly corrections: FxRateCorrectionsService) {}

  onDecided(tx: DbTransaction, documentId: string, outcome: 'approved' | 'returned' | 'rejected') {
    return this.corrections.decide(tx, documentId, outcome);
  }
}
