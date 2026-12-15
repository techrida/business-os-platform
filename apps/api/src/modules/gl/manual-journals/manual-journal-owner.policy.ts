import type { Permission } from '@bos/contracts';
import { manualJournals, scoped } from '@bos/db';
import { eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';

import type { ResourceRef } from '../../../platform/authz/can';
import type { Db, DbTransaction } from '../../../platform/db/db.module';
import { READ_ONLY, type TxScope, withTx } from '../../../platform/db/tx';
import type { DocumentOwnerPolicy } from '../../../platform/documents/documents.ports';

export const MANUAL_JOURNAL_OWNER_TYPE = 'manual_journal';

export interface ManualJournalOwnerHead {
  tenantId: string;
  organizationId: string;
  preparedBy: string;
  status: typeof manualJournals.$inferSelect.status;
}

export type ManualJournalHeadLoader = (
  scope: TxScope,
  id: string,
  tx?: DbTransaction,
) => Promise<ManualJournalOwnerHead | undefined>;

export function drizzleManualJournalHeadLoader(db: Db): ManualJournalHeadLoader {
  return async (scope, id, tx) => {
    const query = (tx ?? db)
      .select({
        tenantId: manualJournals.tenantId,
        organizationId: manualJournals.organizationId,
        preparedBy: manualJournals.preparedBy,
        status: manualJournals.status,
      })
      .from(manualJournals)
      .where(scoped(scope).where(manualJournals, eq(manualJournals.id, id)))
      .limit(1);
    const [found] =
      tx === undefined
        ? await withTx(
            db,
            scope,
            {
              kind: 'system',
              id: 'system:manual-journal-read',
              correlationId: `sys-${randomUUID()}`,
            },
            (readTx) => queryOn(readTx, scope, id),
            READ_ONLY,
          )
        : await query.for('share');
    return found;
  };
}

function queryOn(tx: DbTransaction, scope: TxScope, id: string) {
  return tx
    .select({
      tenantId: manualJournals.tenantId,
      organizationId: manualJournals.organizationId,
      preparedBy: manualJournals.preparedBy,
      status: manualJournals.status,
    })
    .from(manualJournals)
    .where(scoped(scope).where(manualJournals, eq(manualJournals.id, id)))
    .limit(1);
}

export class ManualJournalDocumentOwnerPolicy implements DocumentOwnerPolicy {
  readonly ownerType = MANUAL_JOURNAL_OWNER_TYPE;
  readonly uploadPermission: Permission = 'gl.journal.prepare';
  readonly readPermission: Permission = 'gl.journal.read';

  constructor(private readonly load: ManualJournalHeadLoader) {}

  async resource(scope: TxScope, ownerId: string): Promise<ResourceRef | null> {
    const head = await this.load(scope, ownerId);
    return head === undefined
      ? null
      : {
          tenantId: head.tenantId,
          organizationId: head.organizationId,
          ownerUserId: head.preparedBy,
          customerPartyId: null,
          sodUserIds: [],
        };
  }

  async canAttach(scope: TxScope, ownerId: string, tx?: DbTransaction): Promise<boolean> {
    const head = await this.load(scope, ownerId, tx);
    return head !== undefined && head.status === 'draft';
  }
}
