// The `sales_order` comment subject (US-113, unit C01): comments on a sales order follow its `sales_order.read` read reach.
import { salesOrders, scoped } from '@bos/db';
import { and, eq } from 'drizzle-orm';

import { scopeWhereFor } from '../../platform/authz/authz.service';
import type { Principal } from '../../platform/authz/principal';
import type { DbTransaction } from '../../platform/db/db.module';
import type { TxScope } from '../../platform/db/tx';
import type { CommentSubject } from '../comments/comment-subject';

export class SalesOrderCommentSubject implements CommentSubject {
  readonly type = 'sales_order';

  async read(tx: DbTransaction, principal: Principal, id: string): Promise<boolean> {
    if (principal.orgKind !== 'staff') return false;
    const rows = await tx
      .select({ id: salesOrders.id })
      .from(salesOrders)
      .where(and(eq(salesOrders.id, id), scopeWhereFor(principal, salesOrders, 'sales_order.read')))
      .limit(1);
    return rows.length === 1;
  }

  async label(tx: DbTransaction, scope: TxScope, id: string): Promise<string> {
    const [row] = await tx
      .select({ number: salesOrders.number })
      .from(salesOrders)
      .where(scoped(scope).where(salesOrders, eq(salesOrders.id, id)));
    return row === undefined ? '' : (row.number ?? 'Draft sales order');
  }

  async ownerUserId(tx: DbTransaction, scope: TxScope, id: string): Promise<string | null> {
    const [row] = await tx
      .select({ owner: salesOrders.createdBy })
      .from(salesOrders)
      .where(scoped(scope).where(salesOrders, eq(salesOrders.id, id)));
    return row?.owner ?? null;
  }

  link(id: string): string {
    return `/sales-orders/${id}`;
  }
}
