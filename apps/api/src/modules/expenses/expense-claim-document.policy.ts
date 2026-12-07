// Receipts of an expense claim (P7 unit H14): files owned by `expense_claim`, the claim's id. The employee uploads
// with `expense.claim` while the claim is draft or returned; reads need `expense.read` on the claim (D2:
// `documents.read` alone does not open another employee's receipts).
import { Inject, Injectable } from '@nestjs/common';

import type { ResourceRef } from '../../platform/authz/principal';
import { DB, type Db, type DbTransaction } from '../../platform/db/db.module';
import type { TxScope } from '../../platform/db/tx';
import type { DocumentOwnerPolicy } from '../../platform/documents/documents.ports';
import { ExpenseClaimsService } from './expense-claims.service';
import { EXPENSE_CLAIM_OWNER_TYPE, EXPENSE_RECEIPT_MIME } from './expenses.rules';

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

  resource(_scope: TxScope, _ownerId: string): Promise<ResourceRef | null> {
    throw new Error('not implemented');
  }

  canAttach(_scope: TxScope, _ownerId: string, _tx?: DbTransaction): Promise<boolean> {
    throw new Error('not implemented');
  }

  allowsSystemActor(): Promise<boolean> {
    throw new Error('not implemented');
  }
}
