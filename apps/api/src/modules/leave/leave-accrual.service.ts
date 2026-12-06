// Leave accrual runs (P7 unit H11): one run per period (one BS month, or one whole leave year) credits each eligible
// employee's ledger, prorated by the days employed and capped by the rule's maximum balance. A re-run of a period adds
// nothing: the ledger's unique source key holds one accrual row per (employee, type, run).
import { type LeaveAccrualRunDto, type RunLeaveAccrualBody } from '@bos/contracts';
import { leaveAccrualRuns } from '@bos/db';
import { Inject, Injectable, Optional } from '@nestjs/common';

import { DB, type Db } from '../../platform/db/db.module';
import type { DbTransaction, TxScope } from '../../platform/db/tx';
import { LeaveBalancesService } from './leave-balances.service';
import { LEAVE_CLOCK, LeaveConfigService } from './leave-config.service';
import { LeaveYearsService } from './leave-years.service';
import { LeaveCaller } from './leave.caller';

export type AccrualRunRow = typeof leaveAccrualRuns.$inferSelect;

@Injectable()
export class LeaveAccrualService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: LeaveCaller,
    private readonly years: LeaveYearsService,
    private readonly balances: LeaveBalancesService,
    private readonly config: LeaveConfigService,
    @Optional()
    @Inject(LEAVE_CLOCK)
    private readonly clock: () => Date = () => new Date(),
  ) {}

  // For the daily step. The caller opens the transaction.

  runPeriod(
    _tx: DbTransaction,
    _scope: TxScope,
    _periodStart: string,
    _periodEnd: string,
    _ranBy: string | null,
  ): Promise<AccrualRunRow> {
    throw new Error('not implemented');
  }

  // Routes.

  list(): Promise<LeaveAccrualRunDto[]> {
    throw new Error('not implemented');
  }

  run(_body: RunLeaveAccrualBody): Promise<LeaveAccrualRunDto> {
    throw new Error('not implemented');
  }
}
