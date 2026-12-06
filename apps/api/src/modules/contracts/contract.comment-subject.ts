// The `contract` comment subject (US-113, units C01 and C15): comments on a contract follow its `contract.read` reach.
import { contracts, scoped } from '@bos/db';
import { and, eq } from 'drizzle-orm';

import { scopeWhereFor } from '../../platform/authz/authz.service';
import type { Principal } from '../../platform/authz/principal';
import type { DbTransaction } from '../../platform/db/db.module';
import type { TxScope } from '../../platform/db/tx';
import type { CommentSubject } from '../comments/comment-subject';

export class ContractCommentSubject implements CommentSubject {
  readonly type = 'contract';

  async read(tx: DbTransaction, principal: Principal, id: string): Promise<boolean> {
    if (principal.orgKind !== 'staff') return false;
    const rows = await tx
      .select({ id: contracts.id })
      .from(contracts)
      .where(and(eq(contracts.id, id), scopeWhereFor(principal, contracts, 'contract.read')))
      .limit(1);
    return rows.length === 1;
  }

  async label(tx: DbTransaction, scope: TxScope, id: string): Promise<string> {
    const [row] = await tx
      .select({ number: contracts.number, title: contracts.title })
      .from(contracts)
      .where(scoped(scope).where(contracts, eq(contracts.id, id)));
    return row === undefined ? '' : `${row.number} ${row.title}`;
  }

  async ownerUserId(tx: DbTransaction, scope: TxScope, id: string): Promise<string | null> {
    const [row] = await tx
      .select({ owner: contracts.ownerUserId })
      .from(contracts)
      .where(scoped(scope).where(contracts, eq(contracts.id, id)));
    return row?.owner ?? null;
  }

  link(id: string): string {
    return `/contracts/${id}`;
  }
}
