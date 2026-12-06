// The `quotation` comment subject (US-113, unit C01): comments on a quotation follow its `quotation.read` read reach.
import { quotations, scoped } from '@bos/db';
import { and, eq } from 'drizzle-orm';

import { scopeWhereFor } from '../../platform/authz/authz.service';
import type { Principal } from '../../platform/authz/principal';
import type { DbTransaction } from '../../platform/db/db.module';
import type { TxScope } from '../../platform/db/tx';
import type { CommentSubject } from '../comments/comment-subject';

export class QuotationCommentSubject implements CommentSubject {
  readonly type = 'quotation';

  async read(tx: DbTransaction, principal: Principal, id: string): Promise<boolean> {
    if (principal.orgKind !== 'staff') return false;
    const rows = await tx
      .select({ id: quotations.id })
      .from(quotations)
      .where(and(eq(quotations.id, id), scopeWhereFor(principal, quotations, 'quotation.read')))
      .limit(1);
    return rows.length === 1;
  }

  async label(tx: DbTransaction, scope: TxScope, id: string): Promise<string> {
    const [row] = await tx
      .select({ number: quotations.number })
      .from(quotations)
      .where(scoped(scope).where(quotations, eq(quotations.id, id)));
    return row === undefined ? '' : row.number;
  }

  async ownerUserId(tx: DbTransaction, scope: TxScope, id: string): Promise<string | null> {
    const [row] = await tx
      .select({ owner: quotations.ownerUserId })
      .from(quotations)
      .where(scoped(scope).where(quotations, eq(quotations.id, id)));
    return row?.owner ?? null;
  }

  link(id: string): string {
    return `/quotations/${id}`;
  }
}
