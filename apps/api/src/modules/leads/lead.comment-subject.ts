// The `lead` comment subject (US-113, unit C01): comments on a lead follow its `crm.lead.read` read reach.
import { leads, scoped } from '@bos/db';
import { and, eq } from 'drizzle-orm';

import { scopeWhereFor } from '../../platform/authz/authz.service';
import type { Principal } from '../../platform/authz/principal';
import type { DbTransaction } from '../../platform/db/db.module';
import type { TxScope } from '../../platform/db/tx';
import type { CommentSubject } from '../comments/comment-subject';

export class LeadCommentSubject implements CommentSubject {
  readonly type = 'lead';

  async read(tx: DbTransaction, principal: Principal, id: string): Promise<boolean> {
    if (principal.orgKind !== 'staff') return false;
    const rows = await tx
      .select({ id: leads.id })
      .from(leads)
      .where(and(eq(leads.id, id), scopeWhereFor(principal, leads, 'crm.lead.read')))
      .limit(1);
    return rows.length === 1;
  }

  async label(tx: DbTransaction, scope: TxScope, id: string): Promise<string> {
    const [row] = await tx
      .select({ number: leads.number, title: leads.title })
      .from(leads)
      .where(scoped(scope).where(leads, eq(leads.id, id)));
    return row === undefined ? '' : `${row.number} ${row.title}`;
  }

  async ownerUserId(tx: DbTransaction, scope: TxScope, id: string): Promise<string | null> {
    const [row] = await tx
      .select({ owner: leads.ownerUserId })
      .from(leads)
      .where(scoped(scope).where(leads, eq(leads.id, id)));
    return row?.owner ?? null;
  }

  link(id: string): string {
    return `/leads/${id}`;
  }
}
