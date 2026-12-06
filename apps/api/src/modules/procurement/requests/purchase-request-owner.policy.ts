// The document owner policy of a purchase request (owner type `purchase_request`, owner id = the request id; unit
// S01). A requester attaches and removes files only while the request is a draft or returned, so no file appears on
// a request after its approvers saw it. No background job adds a file to a request, so every system actor is
// refused. The policy decides on the head alone and reads it through a loader, so unit tests need no database; the
// real loader (`drizzlePurchaseRequestHeadLoader`) is what PurchaseRequestsModule registers.
import { purchaseRequests } from '@bos/db';
import { and, eq } from 'drizzle-orm';

import type { ResourceRef } from '../../../platform/authz/can';
import type { Db, DbTransaction } from '../../../platform/db/db.module';
import { READ_ONLY, systemActor, withTx, type TxScope } from '../../../platform/db/tx';
import type { DocumentOwnerPolicy } from '../../../platform/documents/documents.ports';
import { isPrEditable } from './purchase-request.rules';
import { purchaseRequestRef } from './purchase-requests.service';

export const PURCHASE_REQUEST_OWNER_TYPE = 'purchase_request';

type PurchaseRequestStatus = typeof purchaseRequests.$inferSelect.status;

/** What the policy needs of a request: its status and what authz decides on. */
export interface PurchaseRequestOwnerHead {
  tenantId: string;
  organizationId: string;
  requesterUserId: string;
  departmentId: string;
  status: PurchaseRequestStatus;
}

/** With `lock`, the request row is locked FOR SHARE in `tx`, so an attach cannot interleave with a submit. */
export type PurchaseRequestHeadLoader = (
  scope: TxScope,
  purchaseRequestId: string,
  lock?: { tx: DbTransaction; lock: 'share' },
) => Promise<PurchaseRequestOwnerHead | undefined>;

export class PurchaseRequestOwnerPolicy implements DocumentOwnerPolicy {
  readonly ownerType = PURCHASE_REQUEST_OWNER_TYPE;
  readonly uploadPermission = 'procurement.pr.create' as const;
  readonly readPermission = 'procurement.pr.read' as const;
  /**
   * A request's files change only on its own attachment routes: the generic remove and new-version routes would
   * leave the attachment row naming a removed or replaced document.
   */
  readonly ownRoutesOnly = true;

  constructor(private readonly load: PurchaseRequestHeadLoader) {}

  async resource(scope: TxScope, ownerId: string): Promise<ResourceRef | null> {
    const head = await this.load(scope, ownerId, undefined);
    return head === undefined ? null : purchaseRequestRef(head);
  }

  /** A requester may attach to, and remove from, a draft or returned request only. */
  async canAttach(scope: TxScope, ownerId: string, tx?: DbTransaction): Promise<boolean> {
    const head = await this.load(
      scope,
      ownerId,
      tx === undefined ? undefined : { tx, lock: 'share' },
    );
    return head !== undefined && isPrEditable(head.status);
  }

  /** No background job adds a file to a request. */
  allowsSystemActor(): Promise<boolean> {
    return Promise.resolve(false);
  }
}

/**
 * The loader on the real table: the request in this tenant and acting entity. Without `lock` it reads in its own
 * READ_ONLY system-actor transaction, because the documents service calls `resource` with no transaction and a bare
 * read outside a request carries no tenant once purchase_requests has the tenant rule (R-55). With `lock` it reads
 * FOR SHARE in the caller's transaction.
 */
export function drizzlePurchaseRequestHeadLoader(db: Db): PurchaseRequestHeadLoader {
  return async (scope, id, lock) => {
    const key = and(
      eq(purchaseRequests.tenantId, scope.tenantId),
      eq(purchaseRequests.organizationId, scope.organizationId),
      eq(purchaseRequests.id, id),
    );
    const columns = {
      tenantId: purchaseRequests.tenantId,
      organizationId: purchaseRequests.organizationId,
      requesterUserId: purchaseRequests.requesterUserId,
      departmentId: purchaseRequests.departmentId,
      status: purchaseRequests.status,
    };
    const [found] =
      lock === undefined
        ? await withTx(
            db,
            scope,
            systemActor('purchase-request-file-read'),
            async (t) => await t.select(columns).from(purchaseRequests).where(key).limit(1),
            READ_ONLY,
          )
        : await lock.tx
            .select(columns)
            .from(purchaseRequests)
            .where(key)
            .limit(1)
            .for(lock.lock);
    return found;
  };
}
