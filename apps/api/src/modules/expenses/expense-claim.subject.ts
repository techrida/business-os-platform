// The expense_claim approval subject (P7 unit H14). H14 creates no approval request, so nothing calls it yet; it is
// registered so EXPENSE_CLAIM_DOCUMENT_TYPE has an owner. H15 replaces onDecided for a final approval.
import type { DbTransaction } from '../../platform/db/db.module';
import { EXPENSE_CLAIM_DOCUMENT_TYPE } from '../access-settings/access-catalogue';
import type { ApprovalSubject } from '../approvals/requests.service';

export class ExpenseClaimSubject implements ApprovalSubject {
  readonly documentType = EXPENSE_CLAIM_DOCUMENT_TYPE;

  onDecided(
    _tx: DbTransaction,
    _documentId: string,
    _outcome: 'approved' | 'returned' | 'rejected',
  ): Promise<void> {
    throw new Error('not implemented');
  }
}
