import type {
  CloseChecklistDto,
  PeriodCloseItemKey,
  SignCloseItemBody,
  WaiveCloseItemBody,
} from '@bos/contracts';
import { fiscalPeriods } from '@bos/db';
import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';

import { AuditService } from '../../../platform/audit/audit.service';
import { DB, type Db, type DbTransaction } from '../../../platform/db/db.module';
import type { TxScope } from '../../../platform/db/tx';
import { CloseCheckRegistry } from '../periods/close-check.registry';
import type { PeriodCloseHook } from '../periods/gl-periods.service';
import { GlPeriodsService } from '../periods/gl-periods.service';
import { GlCloseCaller } from './gl-close.caller';
import { GlYearCloseService } from './gl-year-close.service';

export type FiscalPeriodRow = typeof fiscalPeriods.$inferSelect;

@Injectable()
export class GlCloseService implements PeriodCloseHook, OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: GlCloseCaller,
    private readonly audit: AuditService,
    private readonly checks: CloseCheckRegistry,
    private readonly periods: GlPeriodsService,
    private readonly years: GlYearCloseService,
  ) {}

  onModuleInit(): void {
    throw new Error('not implemented');
  }

  getChecklist(periodId: string): Promise<CloseChecklistDto> {
    void periodId;
    throw new Error('not implemented');
  }

  sign(
    periodId: string,
    key: PeriodCloseItemKey,
    body: SignCloseItemBody,
    idemKey: string,
  ): Promise<CloseChecklistDto> {
    void periodId;
    void key;
    void body;
    void idemKey;
    throw new Error('not implemented');
  }

  waive(
    periodId: string,
    key: PeriodCloseItemKey,
    body: WaiveCloseItemBody,
    idemKey: string,
  ): Promise<CloseChecklistDto> {
    void periodId;
    void key;
    void body;
    void idemKey;
    throw new Error('not implemented');
  }

  beforeHardClose(tx: DbTransaction, scope: TxScope, period: FiscalPeriodRow): Promise<void> {
    void tx;
    void scope;
    void period;
    throw new Error('not implemented');
  }

  afterHardClose(tx: DbTransaction, scope: TxScope, period: FiscalPeriodRow): Promise<void> {
    void tx;
    void scope;
    void period;
    throw new Error('not implemented');
  }

  afterReopenApproved(tx: DbTransaction, scope: TxScope, period: FiscalPeriodRow): Promise<void> {
    void tx;
    void scope;
    void period;
    throw new Error('not implemented');
  }
}
