import type { DbTransaction } from '../../platform/db/db.module';
import type { ApprovalSubject } from '../approvals/requests.service';
import { FxRevaluationsService } from './fx-revaluations.service';
import { FX_REVALUATION_DOCUMENT_TYPE } from './fx-rules';

export class FxRevaluationSubject implements ApprovalSubject {
  readonly documentType = FX_REVALUATION_DOCUMENT_TYPE;

  constructor(private readonly runs: FxRevaluationsService) {}

  onDecided(tx: DbTransaction, documentId: string, outcome: 'approved' | 'returned' | 'rejected') {
    return this.runs.decide(tx, documentId, outcome);
  }
}
