import type {
  PayablesAgingDto,
  PayablesAgingQuery,
  PayablesDueQuery,
  PayablesDueRowDto,
  VendorStatementDto,
  VendorStatementQuery,
} from '@bos/contracts';
import { Inject, Injectable, Optional } from '@nestjs/common';

import { AuditService } from '../../platform/audit/audit.service';
import { DB, type Db } from '../../platform/db/db.module';
import { PayablesAgingCaller } from './aging.caller';

export const PAYABLES_AGING_CLOCK = Symbol('PAYABLES_AGING_CLOCK');

@Injectable()
export class PayablesAgingService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly caller: PayablesAgingCaller,
    @Optional() @Inject(PAYABLES_AGING_CLOCK) private readonly clock: () => Date = () => new Date(),
  ) {}
  aging(_query: PayablesAgingQuery): Promise<PayablesAgingDto> {
    throw new Error('not implemented');
  }
  due(_query: PayablesDueQuery): Promise<{ rows: PayablesDueRowDto[]; total: number }> {
    throw new Error('not implemented');
  }
  vendorStatement(_vendorId: string, _query: VendorStatementQuery): Promise<VendorStatementDto[]> {
    throw new Error('not implemented');
  }
}
