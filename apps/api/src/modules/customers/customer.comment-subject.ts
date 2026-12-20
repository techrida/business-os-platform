// The `customer` comment subject (US-113, unit C01): comments on a customer follow the customers read rule
// (customerVisibleWhere). Customers are tenant-level, so label and owner read the row by tenant; the comments
// themselves stay entity-owned.
import { customers, parties } from '@bos/db';
import { and, eq } from 'drizzle-orm';

import type { Principal } from '../../platform/authz/principal';
import type { DbTransaction } from '../../platform/db/db.module';
import type { TxScope } from '../../platform/db/tx';
import type { CommentSubject } from '../comments/comment-subject';
import { customerVisibleWhere } from './customer-read-scope';

const inTenant = (scope: TxScope, id: string) =>
  and(eq(customers.tenantId, scope.tenantId), eq(customers.id, id));

export class CustomerCommentSubject implements CommentSubject {
  readonly type = 'customer';

  async read(tx: DbTransaction, principal: Principal, id: string): Promise<boolean> {
    if (principal.orgKind !== 'staff') return false;
    const rows = await tx
      .select({ id: customers.id })
      .from(customers)
      .where(
        and(
          eq(customers.tenantId, principal.tenantId),
          eq(customers.id, id),
          customerVisibleWhere(principal, customers),
        ),
      )
      .limit(1);
    return rows.length === 1;
  }

  async label(tx: DbTransaction, scope: TxScope, id: string): Promise<string> {
    const [row] = await tx
      .select({ legalName: parties.legalName })
      .from(customers)
      .innerJoin(
        parties,
        and(eq(parties.tenantId, customers.tenantId), eq(parties.id, customers.id)),
      )
      .where(inTenant(scope, id));
    return row?.legalName ?? '';
  }

  async ownerUserId(tx: DbTransaction, scope: TxScope, id: string): Promise<string | null> {
    const [row] = await tx
      .select({ owner: customers.ownerUserId })
      .from(customers)
      .where(inTenant(scope, id));
    return row?.owner ?? null;
  }

  link(id: string): string {
    return `/customers/${id}`;
  }
}
