import type { ListVendorHistoryQuery, RecordActivityRow, VendorHistoryRow } from '@bos/contracts';
import { Inject, Injectable } from '@nestjs/common';

import { AuditService } from '../../../platform/audit/audit.service';
import { DB, type Db } from '../../../platform/db/db.module';
import { VendorsCaller } from '../vendors.caller';
import { VendorsService } from '../vendors.service';

@Injectable()
export class VendorHistoryService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: VendorsCaller,
    private readonly vendors: VendorsService,
    private readonly audit: AuditService,
  ) {}

  async list(_vendorId: string, _query: ListVendorHistoryQuery): Promise<VendorHistoryRow[]> {
    throw new Error('not implemented');
  }

  async activity(_vendorId: string): Promise<RecordActivityRow[]> {
    throw new Error('not implemented');
  }
}
