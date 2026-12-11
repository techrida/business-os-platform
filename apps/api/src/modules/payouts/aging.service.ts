// PayablesAgingService: the read side of payables (P7 unit F12): the aging as of a day, the due list of approved
// bills with a balance left, and one vendor statement per currency. Every figure is computed on read from
// `open_items` and `open_item_allocations`; nothing is stored. "Today" is the Kathmandu calendar day of the clock.
// Reads only: the acting entity scopes every query, so another entity's rows never appear.
import {
  type PayablesAgingDto,
  type PayablesAgingQuery,
  type PayablesDueQuery,
  type PayablesDueRowDto,
  type VendorStatementDto,
  type VendorStatementQuery,
} from '@bos/contracts';
import { Inject, Injectable, Optional } from '@nestjs/common';

import { AuditService } from '../../platform/audit/audit.service';
import { DB, type Db, type DbTransaction } from '../../platform/db/db.module';
import type { TxScope } from '../../platform/db/tx';
import { kathmanduDay } from '../receivables/receivables.rules';
import { PayablesAgingCaller } from './aging.caller';
import type { AsOfFilter, AsOfItem } from './aging.rules';

/** Injection token for a test clock; production falls back to the system time. */
export const PAYABLES_AGING_CLOCK = Symbol('PAYABLES_AGING_CLOCK');

@Injectable()
export class PayablesAgingService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly caller: PayablesAgingCaller,
    @Optional()
    @Inject(PAYABLES_AGING_CLOCK)
    private readonly clock: () => Date = () => new Date(),
  ) {}

  aging(_query: PayablesAgingQuery): Promise<PayablesAgingDto> {
    throw new Error('not implemented');
  }

  due(_query: PayablesDueQuery): Promise<{ rows: PayablesDueRowDto[]; total: number }> {
    throw new Error('not implemented');
  }

  vendorStatement(
    _vendorId: string,
    _query: VendorStatementQuery,
  ): Promise<VendorStatementDto[]> {
    throw new Error('not implemented');
  }

  private today(): string {
    return kathmanduDay(this.clock());
  }

  private openItemsAsOf(
    _tx: DbTransaction,
    _scope: TxScope,
    _filter: AsOfFilter,
    _asOf: string,
  ): Promise<AsOfItem[]> {
    throw new Error('not implemented');
  }
}
