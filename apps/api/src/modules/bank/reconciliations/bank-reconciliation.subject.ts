import { BANK_RECONCILIATION_DOCUMENT_TYPE } from '@bos/contracts';

import type { DbTransaction } from '../../../platform/db/tx';
import type { ApprovalSubject } from '../../approvals/requests.service';
import { BankReconciliationsService } from './bank-reconciliations.service';

export class BankReconciliationSubject implements ApprovalSubject {
  readonly documentType = BANK_RECONCILIATION_DOCUMENT_TYPE;

  constructor(private readonly service: BankReconciliationsService) {}

  onDecided(
    _tx: DbTransaction,
    _documentId: string,
    _outcome: 'approved' | 'returned' | 'rejected',
  ): Promise<void> {
    throw new Error('not implemented');
  }

  onCancelled(_tx: DbTransaction, _documentId: string, _reason: string): Promise<void> {
    throw new Error('not implemented');
  }
}
