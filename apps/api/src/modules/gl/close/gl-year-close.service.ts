import type { FiscalYearDto, VersionBody } from '@bos/contracts';
import { type fiscalPeriods } from '@bos/db';
import { Inject, Injectable } from '@nestjs/common';

import { AuditService } from '../../../platform/audit/audit.service';
import { DB, type Db, type DbTransaction } from '../../../platform/db/db.module';
import type { TxScope } from '../../../platform/db/tx';
import { LedgerService } from '../../ledger/ledger.service';
import { GlPeriodsService } from '../periods/gl-periods.service';
import { GlCloseCaller } from './gl-close.caller';

type FiscalPeriodRow = typeof fiscalPeriods.$inferSelect;

@Injectable()
export class GlYearCloseService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: GlCloseCaller,
    private readonly audit: AuditService,
    private readonly ledger: LedgerService,
    private readonly periods: GlPeriodsService,
  ) {}

  close(yearId: string, body: VersionBody, idemKey: string): Promise<FiscalYearDto> {
    void yearId;
    void body;
    void idemKey;
    throw new Error('not implemented');
  }

  reopenForPeriod(tx: DbTransaction, scope: TxScope, period: FiscalPeriodRow): Promise<void> {
    void tx;
    void scope;
    void period;
    throw new Error('not implemented');
  }
}
