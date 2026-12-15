import { purchaseOrders, purchaseRequests, scoped } from '@bos/db';
import { and, eq } from 'drizzle-orm';

import type { Principal } from '../../../platform/authz/principal';
import type { DbTransaction } from '../../../platform/db/db.module';
import type { TxScope } from '../../../platform/db/tx';
import type { CommentSubject } from '../../comments/comment-subject';
import { holdsPoRead, poReadWhere } from './po-read-access';

export class PurchaseOrderCommentSubject implements CommentSubject {
  readonly type = 'purchase_order';

  async read(tx: DbTransaction, principal: Principal, id: string): Promise<boolean> {
    if (principal.orgKind !== 'staff' || !holdsPoRead(principal)) return false;
    const rows = await tx
      .select({ id: purchaseOrders.id })
      .from(purchaseOrders)
      .innerJoin(
        purchaseRequests,
        and(
          eq(purchaseRequests.tenantId, purchaseOrders.tenantId),
          eq(purchaseRequests.id, purchaseOrders.purchaseRequestId),
        ),
      )
      .where(
        and(
          eq(purchaseOrders.id, id),
          eq(purchaseOrders.tenantId, principal.tenantId),
          eq(purchaseOrders.organizationId, principal.organizationId),
          poReadWhere(principal),
        ),
      )
      .limit(1);
    return rows.length === 1;
  }

  async label(tx: DbTransaction, scope: TxScope, id: string): Promise<string> {
    const [row] = await tx
      .select({ number: purchaseOrders.number })
      .from(purchaseOrders)
      .where(scoped(scope).where(purchaseOrders, eq(purchaseOrders.id, id)));
    return row?.number ?? '';
  }

  async ownerUserId(tx: DbTransaction, scope: TxScope, id: string): Promise<string | null> {
    const [row] = await tx
      .select({ owner: purchaseOrders.createdBy })
      .from(purchaseOrders)
      .where(scoped(scope).where(purchaseOrders, eq(purchaseOrders.id, id)));
    return row?.owner ?? null;
  }

  link(id: string): string {
    return `/procurement/orders/${id}`;
  }
}
