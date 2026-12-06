// RfqComparisonService (unit S05): the line comparison of an RFQ, read in one read-only transaction with the tenant
// and entity filter on every select (R-07), and computed by comparison.rules. Internal only, never a portal view.
import type { RfqComparisonView } from '@bos/contracts';
import { Inject, Injectable } from '@nestjs/common';

import { DB, type Db } from '../../../../platform/db/db.module';
import { PurchaseRequestsCaller } from '../../requests/purchase-requests.caller';

@Injectable()
export class RfqComparisonService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: PurchaseRequestsCaller,
  ) {}

  /** The comparison of RFQ `rfqId` in the caller's entity. 404 when it is not there. */
  view(_rfqId: string): Promise<RfqComparisonView> {
    throw new Error('not implemented');
  }
}
