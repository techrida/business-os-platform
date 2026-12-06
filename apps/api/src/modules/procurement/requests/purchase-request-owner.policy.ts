// The document owner policy of a purchase request (owner type `purchase_request`, owner id = the request id; unit
// S01). A requester attaches and removes files only while the request is a draft or returned, so no file appears on
// a request after its approvers saw it. No background job adds a file to a request, so every system actor is
// refused. The policy decides on the head alone and reads it through a loader, so unit tests need no database; the
// real loader (`drizzlePurchaseRequestHeadLoader`) is what PurchaseRequestsModule registers.
import { purchaseRequests } from '@bos/db';

import type { ResourceRef } from '../../../platform/authz/can';
import type { Db, DbTransaction } from '../../../platform/db/db.module';
import type { TxScope } from '../../../platform/db/tx';
import type { DocumentOwnerPolicy } from '../../../platform/documents/documents.ports';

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

  constructor(private readonly load: PurchaseRequestHeadLoader) {}

  resource(_scope: TxScope, _ownerId: string): Promise<ResourceRef | null> {
    throw new Error('not implemented');
  }

  canAttach(_scope: TxScope, _ownerId: string, _tx?: DbTransaction): Promise<boolean> {
    throw new Error('not implemented');
  }

  allowsSystemActor(): Promise<boolean> {
    throw new Error('not implemented');
  }
}

export function drizzlePurchaseRequestHeadLoader(_db: Db): PurchaseRequestHeadLoader {
  return () => {
    throw new Error('not implemented');
  };
}
