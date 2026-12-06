// The `invoice` comment subject (US-113, unit C01): comments on an invoice follow its `invoice.read` read reach.
import { invoices, scoped } from '@bos/db';
import { and, eq } from 'drizzle-orm';

import { scopeWhereFor } from '../../platform/authz/authz.service';
import type { Principal } from '../../platform/authz/principal';
import type { DbTransaction } from '../../platform/db/db.module';
import type { TxScope } from '../../platform/db/tx';
import type { CommentSubject } from '../comments/comment-subject';

export class InvoiceCommentSubject implements CommentSubject {
  readonly type = 'invoice';

  async read(tx: DbTransaction, principal: Principal, id: string): Promise<boolean> {
    if (principal.orgKind !== 'staff') return false;
    const rows = await tx
      .select({ id: invoices.id })
      .from(invoices)
      .where(and(eq(invoices.id, id), scopeWhereFor(principal, invoices, 'invoice.read')))
      .limit(1);
    return rows.length === 1;
  }

  async label(tx: DbTransaction, scope: TxScope, id: string): Promise<string> {
    const [row] = await tx
      .select({ number: invoices.number })
      .from(invoices)
      .where(scoped(scope).where(invoices, eq(invoices.id, id)));
    return row === undefined ? '' : (row.number ?? 'Draft invoice');
  }

  async ownerUserId(tx: DbTransaction, scope: TxScope, id: string): Promise<string | null> {
    const [row] = await tx
      .select({ owner: invoices.createdBy })
      .from(invoices)
      .where(scoped(scope).where(invoices, eq(invoices.id, id)));
    return row?.owner ?? null;
  }

  link(id: string): string {
    return `/invoices/${id}`;
  }
}
