// Receipts of an expense claim (P7 unit H14): files owned by `expense_claim`, the claim's id. The employee uploads
// with `expense.claim` while the claim is draft or returned; reads need `expense.read` on the claim (D2:
// `documents.read` alone does not open another employee's receipts).
import { Inject, Injectable } from '@nestjs/common';

import type { ResourceRef } from '../../platform/authz/principal';
import { DB, type Db, type DbTransaction } from '../../platform/db/db.module';
import { requestTx, withTx, READ_ONLY, type TxScope } from '../../platform/db/tx';
import type { DocumentOwnerPolicy } from '../../platform/documents/documents.ports';
import { ExpenseClaimsService } from './expense-claims.service';
import { EXPENSE_CLAIM_OWNER_TYPE, EXPENSE_RECEIPT_MIME, EXPENSE_EDITABLE } from './expenses.rules';

@Injectable()
export class ExpenseClaimDocumentPolicy implements DocumentOwnerPolicy {
  readonly ownerType = EXPENSE_CLAIM_OWNER_TYPE;
  readonly uploadPermission = 'expense.claim' as const;
  readonly readPermission = 'expense.read' as const;
  readonly readPermissionOnly = true;
  readonly allowedMime = EXPENSE_RECEIPT_MIME;

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly claims: ExpenseClaimsService,
  ) {}

  private head(scope: TxScope, ownerId: string, tx?: DbTransaction) {
    return tx
      ? this.claims.loadHead(tx, scope, ownerId, 'share')
      : withTx(
          this.db,
          scope,
          requestTx().actor,
          async (t) => this.claims.loadHead(t, scope, ownerId, null),
          READ_ONLY,
        );
  }
  async resource(scope: TxScope, ownerId: string): Promise<ResourceRef | null> {
    const h = await this.head(scope, ownerId);
    return h ? { ...scope, ownerUserId: h.employeeUserId ?? undefined } : null;
  }
  async canAttach(scope: TxScope, ownerId: string, tx?: DbTransaction): Promise<boolean> {
    const h = await this.head(scope, ownerId, tx);
    return h !== null && EXPENSE_EDITABLE.includes(h.row.status);
  }
  allowsSystemActor(): Promise<boolean> {
    return Promise.resolve(false);
  }
}
