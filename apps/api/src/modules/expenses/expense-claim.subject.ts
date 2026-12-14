import type { ApprovalContext } from '@bos/contracts';
import { expenseClaims, scoped } from '@bos/db';
import { ConflictException, Injectable, Logger } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';

import type { Principal } from '../../platform/authz/principal';
import type { Db, DbTransaction } from '../../platform/db/db.module';
import type { Actor, TxScope } from '../../platform/db/tx';
import { readTxContext } from '../../platform/documents/tx-context';
import { EXPENSE_CLAIM_DOCUMENT_TYPE } from '../access-settings/access-catalogue';
import type { ApprovalSubject } from '../approvals/requests.service';
import { ExpenseApprovalService } from './approval/expense-approval.service';
import { ExpenseClaimDocumentPolicy } from './expense-claim-document.policy';
import { expenseClaimContext } from './approval/expense-claim.context';
import { EXPENSE_FINAL_STATUSES } from './approval/expense-approval.rules';

const invalidStatus = () =>
  new ConflictException({
    code: 'expense_claim_status_invalid',
    message: 'This claim is not waiting for a decision.',
  });

const notFound = () =>
  new ConflictException({ code: 'not_found', message: 'The claim was not found' });

function actorOf(ctx: Awaited<ReturnType<typeof readTxContext>>, claimId: string): Actor {
  return {
    kind: ctx.actorKind as Actor['kind'],
    id: ctx.actorId,
    correlationId: `expense_claim:${claimId}`,
  };
}

@Injectable()
export class ExpenseClaimSubject implements ApprovalSubject {
  readonly documentType = EXPENSE_CLAIM_DOCUMENT_TYPE;
  private readonly log = new Logger(ExpenseClaimSubject.name);

  constructor(
    private readonly approval: ExpenseApprovalService,
    private readonly receipts: ExpenseClaimDocumentPolicy,
  ) {}

  async onDecided(
    tx: DbTransaction,
    documentId: string,
    outcome: 'approved' | 'returned' | 'rejected',
  ): Promise<void> {
    const ctx = await readTxContext(tx);
    const { scope } = ctx;
    const where = scoped(scope).where(expenseClaims, eq(expenseClaims.id, documentId));
    const [claim] = await tx.select().from(expenseClaims).where(where).for('update');
    if (!claim) throw notFound();
    if (
      outcome === 'approved' &&
      (EXPENSE_FINAL_STATUSES as readonly string[]).includes(claim.status)
    ) {
      this.log.warn(
        `expense claim ${claim.id} is already ${claim.status}; leaving its payout unchanged`,
      );
      return;
    }
    if (claim.status !== 'submitted') throw invalidStatus();
    if (outcome === 'approved') {
      await this.approval.finalApprove(tx, scope, actorOf(ctx, claim.id), claim);
      return;
    }
    await tx
      .update(expenseClaims)
      .set({ status: outcome, updatedAt: new Date(), version: sql`${expenseClaims.version} + 1` })
      .where(where);
  }

  link(_tx: DbTransaction, documentId: string): string {
    return `/expenses/claims/${documentId}`;
  }

  context(
    q: Db,
    scope: TxScope,
    request: { documentId: string; snapshot: unknown },
    viewer: Principal,
  ): Promise<ApprovalContext | null> {
    return expenseClaimContext(q, scope, request.documentId, viewer, this.receipts);
  }
}
