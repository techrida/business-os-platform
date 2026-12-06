// Leave years (P7 unit H11): the AD start and end days of one year of balances. Only yearFor creates a year by itself
// (for H12, H20, H23); the daily steps and accrual use findYear and skip or refuse when none exists. Closing a year
// carries unused days into the next one up to the rule's cap and expires the rest.
import { type CreateLeaveYearBody, type LeaveYearBasis, type LeaveYearDto } from '@bos/contracts';
import { leaveYears } from '@bos/db';
import { Inject, Injectable, Optional } from '@nestjs/common';

import { DB, type Db } from '../../platform/db/db.module';
import type { DbTransaction, TxScope } from '../../platform/db/tx';
import { LeaveBalancesService } from './leave-balances.service';
import { LEAVE_CLOCK, LeaveConfigService, type PeopleVersionBody } from './leave-config.service';
import { LeaveCaller } from './leave.caller';

export type LeaveYearRow = typeof leaveYears.$inferSelect;

export function bounds(
  _basis: LeaveYearBasis,
  _day: string,
): { label: string; start: string; end: string } {
  throw new Error('not implemented');
}

export function toYearDto(_row: LeaveYearRow): LeaveYearDto {
  throw new Error('not implemented');
}

@Injectable()
export class LeaveYearsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: LeaveCaller,
    private readonly balances: LeaveBalancesService,
    private readonly config: LeaveConfigService,
    @Optional()
    @Inject(LEAVE_CLOCK)
    private readonly clock: () => Date = () => new Date(),
  ) {}

  // For other units (ledger api.md section 9d). The caller opens the transaction.

  yearFor(
    _tx: DbTransaction,
    _scope: TxScope,
    _day: string,
  ): Promise<{ id: string; label: string; startDate: string; endDate: string }> {
    throw new Error('not implemented');
  }

  /** The year holding `day`, or null. Never creates one (the daily steps and accrual use it). */
  findYear(_tx: DbTransaction, _scope: TxScope, _day: string): Promise<LeaveYearRow | null> {
    throw new Error('not implemented');
  }

  // For the daily step.

  closeEnded(_tx: DbTransaction, _scope: TxScope, _day: string): Promise<number> {
    throw new Error('not implemented');
  }

  expireCarried(_tx: DbTransaction, _scope: TxScope, _day: string): Promise<number> {
    throw new Error('not implemented');
  }

  // Routes.

  list(): Promise<LeaveYearDto[]> {
    throw new Error('not implemented');
  }

  create(_body: CreateLeaveYearBody): Promise<LeaveYearDto> {
    throw new Error('not implemented');
  }

  close(_id: string, _body: PeopleVersionBody): Promise<LeaveYearDto> {
    throw new Error('not implemented');
  }
}
