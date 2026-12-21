import { parties, vendors } from '@bos/db';
import { and, eq } from 'drizzle-orm';

import type { Principal } from '../../platform/authz/principal';
import type { DbTransaction } from '../../platform/db/db.module';
import type { TxScope } from '../../platform/db/tx';
import type { CommentSubject } from '../comments/comment-subject';
import { vendorVisibleWhere } from './vendors.queries';

export class VendorCommentSubject implements CommentSubject {
  readonly type = 'vendor';

  async read(tx: DbTransaction, principal: Principal, id: string): Promise<boolean> {
    if (principal.orgKind !== 'staff') return false;
    const rows = await tx
      .select({ id: vendors.id })
      .from(vendors)
      .where(
        and(eq(vendors.id, id), vendorVisibleWhere(principal.tenantId, principal, 'vendor.read')),
      )
      .limit(1);
    return rows.length === 1;
  }

  async label(tx: DbTransaction, scope: TxScope, id: string): Promise<string> {
    const [row] = await tx
      .select({ legalName: parties.legalName })
      .from(parties)
      .where(and(eq(parties.tenantId, scope.tenantId), eq(parties.id, id)));
    return row?.legalName ?? '';
  }

  async ownerUserId(tx: DbTransaction, scope: TxScope, id: string): Promise<string | null> {
    const [row] = await tx
      .select({ owner: vendors.ownerUserId })
      .from(vendors)
      .where(and(eq(vendors.tenantId, scope.tenantId), eq(vendors.id, id)));
    return row?.owner ?? null;
  }

  link(id: string): string {
    return `/vendors/${id}`;
  }
}
