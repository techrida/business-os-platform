// Source read for the New vendor return page (P7 unit S35).
import type { VendorReturnSource, VendorReturnSourceQuery } from '@bos/contracts';
import { Inject, Injectable } from '@nestjs/common';

import { DB, type Db } from '../../../../platform/db/db.module';
import { StockReturnsCaller } from '../stock-returns.caller';

@Injectable()
export class VendorReturnSourceService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: StockReturnsCaller,
  ) {}

  source(query: VendorReturnSourceQuery): Promise<VendorReturnSource> {
    void query;
    throw new Error('not implemented');
  }
}
