// The `opportunity` comment subject (US-113, unit C01): comments on an opportunity follow its `crm.opportunity.read` read reach.
import { opportunities, scoped } from '@bos/db';
import { and, eq } from 'drizzle-orm';

import { scopeWhereFor } from '../../platform/authz/authz.service';
import type { Principal } from '../../platform/authz/principal';
import type { DbTransaction } from '../../platform/db/db.module';
import type { TxScope } from '../../platform/db/tx';
import type { CommentSubject } from '../comments/comment-subject';

export class OpportunityCommentSubject implements CommentSubject {
  readonly type = 'opportunity';

  async read(tx: DbTransaction, principal: Principal, id: string): Promise<boolean> {
    if (principal.orgKind !== 'staff') return false;
    const rows = await tx
      .select({ id: opportunities.id })
      .from(opportunities)
      .where(
        and(
          eq(opportunities.id, id),
          scopeWhereFor(principal, opportunities, 'crm.opportunity.read'),
        ),
      )
      .limit(1);
    return rows.length === 1;
  }

  async label(tx: DbTransaction, scope: TxScope, id: string): Promise<string> {
    const [row] = await tx
      .select({ number: opportunities.number, name: opportunities.name })
      .from(opportunities)
      .where(scoped(scope).where(opportunities, eq(opportunities.id, id)));
    return row === undefined ? '' : `${row.number} ${row.name}`;
  }

  async ownerUserId(tx: DbTransaction, scope: TxScope, id: string): Promise<string | null> {
    const [row] = await tx
      .select({ owner: opportunities.ownerUserId })
      .from(opportunities)
      .where(scoped(scope).where(opportunities, eq(opportunities.id, id)));
    return row?.owner ?? null;
  }

  link(id: string): string {
    return `/opportunities/${id}`;
  }
}
