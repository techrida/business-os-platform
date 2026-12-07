import { expenseClaims, scoped } from '@bos/db';
import { eq, sql } from 'drizzle-orm';
import { readTxContext } from '../../platform/documents/tx-context';
import { conflict } from './expenses.rules';
// The expense_claim approval subject (P7 unit H14). H14 creates no approval request, so nothing calls it yet; it is
// registered so EXPENSE_CLAIM_DOCUMENT_TYPE has an owner. H15 replaces onDecided for a final approval.
import type { DbTransaction } from '../../platform/db/db.module';
import { EXPENSE_CLAIM_DOCUMENT_TYPE } from '../access-settings/access-catalogue';
import type { ApprovalSubject } from '../approvals/requests.service';

export class ExpenseClaimSubject implements ApprovalSubject {
  readonly documentType = EXPENSE_CLAIM_DOCUMENT_TYPE;

  async onDecided(
    tx: DbTransaction,
    documentId: string,
    outcome: 'approved' | 'returned' | 'rejected',
  ): Promise<void> {
    const { scope } = await readTxContext(tx);
    const where = scoped(scope).where(expenseClaims, eq(expenseClaims.id, documentId));
    const [row] = await tx.select().from(expenseClaims).where(where).for('update');
    if (!row || row.status !== 'submitted')
      throw conflict('This claim is not waiting for a decision.');
    if (outcome === 'approved') throw new Error('expense claim approval arrives with unit H15');
    await tx
      .update(expenseClaims)
      .set({ status: outcome, updatedAt: new Date(), version: sql`${expenseClaims.version}+1` })
      .where(where);
  }
}
