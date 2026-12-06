// The `payment` comment subject (US-113, unit C01): comments on a payment follow its `payment.read` read reach. A
// payment has no staff owner (submitted_by can be a portal user), so it sends no "New comment" notice.
import { payments, scoped } from '@bos/db';
import { and, eq } from 'drizzle-orm';

import { scopeWhereFor } from '../../platform/authz/authz.service';
import type { Principal } from '../../platform/authz/principal';
import type { DbTransaction } from '../../platform/db/db.module';
import type { TxScope } from '../../platform/db/tx';
import type { CommentSubject } from '../comments/comment-subject';

export class PaymentCommentSubject implements CommentSubject {
  readonly type = 'payment';

  async read(tx: DbTransaction, principal: Principal, id: string): Promise<boolean> {
    if (principal.orgKind !== 'staff') return false;
    const rows = await tx
      .select({ id: payments.id })
      .from(payments)
      .where(and(eq(payments.id, id), scopeWhereFor(principal, payments, 'payment.read')))
      .limit(1);
    return rows.length === 1;
  }

  async label(tx: DbTransaction, scope: TxScope, id: string): Promise<string> {
    const [row] = await tx
      .select({ number: payments.number })
      .from(payments)
      .where(scoped(scope).where(payments, eq(payments.id, id)));
    return row === undefined ? '' : (row.number ?? 'Payment');
  }

  ownerUserId(): Promise<string | null> {
    return Promise.resolve(null);
  }

  link(id: string): string {
    return `/payments/${id}`;
  }
}
