// The document owner policy of an RFQ (owner type `rfq`, owner id = the RFQ id; unit S03): files Procurement shares
// with the invited vendors. Files change only while the RFQ is open. No background job adds a file to an RFQ, so
// every system actor is refused. The policy decides on the head alone and reads it through a loader, so unit tests
// need no database; the real loader (`drizzleRfqHeadLoader`) is what SourcingModule registers.
import { rfqs } from '@bos/db';
import { and, eq } from 'drizzle-orm';

import type { ResourceRef } from '../../../platform/authz/can';
import type { Db, DbTransaction } from '../../../platform/db/db.module';
import { READ_ONLY, systemActor, withTx, type TxScope } from '../../../platform/db/tx';
import type { DocumentOwnerPolicy } from '../../../platform/documents/documents.ports';

export const RFQ_OWNER_TYPE = 'rfq';

type RfqStatus = typeof rfqs.$inferSelect.status;

/** What the policy needs of an RFQ: its entity and status. */
export interface RfqOwnerHead {
  tenantId: string;
  organizationId: string;
  status: RfqStatus;
}

/** With `lock`, the RFQ row is locked FOR SHARE in `tx`, so a file cannot be added while a status change runs. */
export type RfqHeadLoader = (
  scope: TxScope,
  rfqId: string,
  lock?: { tx: DbTransaction; lock: 'share' },
) => Promise<RfqOwnerHead | undefined>;

export class RfqOwnerPolicy implements DocumentOwnerPolicy {
  readonly ownerType = RFQ_OWNER_TYPE;
  readonly uploadPermission = 'procurement.sourcing' as const;
  readonly readPermission = 'procurement.sourcing' as const;
  /**
   * An RFQ's files change only on its own attachment routes: the generic remove and new-version routes would leave
   * the attachment row naming a removed or replaced document, which the RFQ page could then not remove.
   */
  readonly ownRoutesOnly = true;

  constructor(private readonly load: RfqHeadLoader) {}

  async resource(scope: TxScope, ownerId: string): Promise<ResourceRef | null> {
    const head = await this.load(scope, ownerId, undefined);
    return head === undefined
      ? null
      : { tenantId: head.tenantId, organizationId: head.organizationId };
  }

  /** Files are shared and removed only while the RFQ is open. */
  async canAttach(scope: TxScope, ownerId: string, tx?: DbTransaction): Promise<boolean> {
    const head = await this.load(
      scope,
      ownerId,
      tx === undefined ? undefined : { tx, lock: 'share' },
    );
    return head !== undefined && head.status === 'open';
  }

  /** No background job adds a file to an RFQ. */
  allowsSystemActor(): Promise<boolean> {
    return Promise.resolve(false);
  }
}

/**
 * The loader on the real table: the RFQ in this tenant and acting entity. Without `lock` it reads in its own
 * READ_ONLY system-actor transaction, because the documents service calls `resource` with no transaction and a bare
 * read outside a request carries no tenant once rfqs has the tenant rule (R-55). With `lock` it reads FOR SHARE in
 * the caller's transaction.
 */
export function drizzleRfqHeadLoader(db: Db): RfqHeadLoader {
  return async (scope, id, lock) => {
    const key = and(
      eq(rfqs.tenantId, scope.tenantId),
      eq(rfqs.organizationId, scope.organizationId),
      eq(rfqs.id, id),
    );
    const columns = {
      tenantId: rfqs.tenantId,
      organizationId: rfqs.organizationId,
      status: rfqs.status,
    };
    const [found] =
      lock === undefined
        ? await withTx(
            db,
            scope,
            systemActor('rfq-file-read'),
            async (t) => await t.select(columns).from(rfqs).where(key).limit(1),
            READ_ONLY,
          )
        : await lock.tx.select(columns).from(rfqs).where(key).limit(1).for(lock.lock);
    return found;
  };
}
