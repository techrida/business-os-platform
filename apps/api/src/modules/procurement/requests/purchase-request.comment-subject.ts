import { purchaseRequests, scoped } from '@bos/db';
import { and, eq } from 'drizzle-orm';

import type { Principal } from '../../../platform/authz/principal';
import type { DbTransaction } from '../../../platform/db/db.module';
import type { TxScope } from '../../../platform/db/tx';
import type { CommentSubject } from '../../comments/comment-subject';
import { purchaseRequestScopeWhere } from './purchase-requests.service';

export class PurchaseRequestCommentSubject implements CommentSubject {
  readonly type = 'purchase_request';

  async read(tx: DbTransaction, principal: Principal, id: string): Promise<boolean> {
    if (principal.orgKind !== 'staff') return false;
    const rows = await tx
      .select({ id: purchaseRequests.id })
      .from(purchaseRequests)
      .where(
        and(
          eq(purchaseRequests.id, id),
          eq(purchaseRequests.tenantId, principal.tenantId),
          eq(purchaseRequests.organizationId, principal.organizationId),
          purchaseRequestScopeWhere(principal, 'procurement.pr.read'),
        ),
      )
      .limit(1);
    return rows.length === 1;
  }

  async label(tx: DbTransaction, scope: TxScope, id: string): Promise<string> {
    const [row] = await tx
      .select({ number: purchaseRequests.number })
      .from(purchaseRequests)
      .where(scoped(scope).where(purchaseRequests, eq(purchaseRequests.id, id)));
    return row?.number ?? 'Draft purchase request';
  }

  async ownerUserId(tx: DbTransaction, scope: TxScope, id: string): Promise<string | null> {
    const [row] = await tx
      .select({ owner: purchaseRequests.requesterUserId })
      .from(purchaseRequests)
      .where(scoped(scope).where(purchaseRequests, eq(purchaseRequests.id, id)));
    return row?.owner ?? null;
  }

  link(id: string): string {
    return `/procurement/requests/${id}`;
  }
}
