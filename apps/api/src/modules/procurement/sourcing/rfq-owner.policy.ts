// The document owner policy of an RFQ (owner type `rfq`, owner id = the RFQ id; unit S03): files Procurement shares
// with the invited vendors. Files change only while the RFQ is open. No background job adds a file to an RFQ, so
// every system actor is refused. The policy decides on the head alone and reads it through a loader, so unit tests
// need no database; the real loader (`drizzleRfqHeadLoader`) is what SourcingModule registers.
import type { rfqs } from '@bos/db';

import type { ResourceRef } from '../../../platform/authz/can';
import type { Db, DbTransaction } from '../../../platform/db/db.module';
import type { TxScope } from '../../../platform/db/tx';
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

  constructor(private readonly load: RfqHeadLoader) {}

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

export function drizzleRfqHeadLoader(_db: Db): RfqHeadLoader {
  throw new Error('not implemented');
}
