import { BANK_RECONCILIATION_DOCUMENT_TYPE } from '@bos/contracts';

import type { DbTransaction } from '../../../platform/db/tx';
import type { ApprovalSubject } from '../../approvals/requests.service';
import { BankReconciliationsService } from './bank-reconciliations.service';

export class BankReconciliationSubject implements ApprovalSubject {
  readonly documentType = BANK_RECONCILIATION_DOCUMENT_TYPE;

  constructor(private readonly service: BankReconciliationsService) {}

  onDecided(
    tx: DbTransaction,
    documentId: string,
    outcome: 'approved' | 'returned' | 'rejected',
  ): Promise<void> {
    if (outcome === 'approved') return this.service.applyApproved(tx, documentId);
    return this.service.markReturned(tx, documentId);
  }

  onCancelled(_tx: DbTransaction, _documentId: string, _reason: string): Promise<void> {
    return Promise.resolve();
  }
}
