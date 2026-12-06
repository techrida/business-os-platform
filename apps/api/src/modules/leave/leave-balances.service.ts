// The leave balance ledger (P7 unit H11): a balance is the sum of append-only ledger rows, never stored. writeEntry
// is the one writer, idempotent per source; adjustments are HR's manual rows. Private (sensitive) types are left out
// for a caller without leave.sensitive.read over the employee.
import {
  type CreateLeaveAdjustmentBody,
  type LeaveBalanceDto,
  type LeaveBalanceEntryDto,
  type ListLeaveBalanceEntriesQuery,
  type ListLeaveBalancesQuery,
} from '@bos/contracts';
import { leaveBalanceEntries } from '@bos/db';
import { Inject, Injectable, Optional } from '@nestjs/common';

import { DB, type Db } from '../../platform/db/db.module';
import type { DbTransaction, TxScope } from '../../platform/db/tx';
import { EmployeesService } from '../employees/employees.service';
import { LEAVE_CLOCK, LeaveConfigService } from './leave-config.service';
import { LeaveCaller } from './leave.caller';

export interface WriteLeaveEntry {
  employeeId: string;
  leaveTypeId: string;
  leaveYearId: string;
  entryKind:
    | 'opening'
    | 'accrual'
    | 'taken'
    | 'returned'
    | 'carry_forward'
    | 'expiry'
    | 'adjustment'
    | 'comp_credit';
  days: string;
  effectiveDate: string;
  sourceType: 'leave_request' | 'leave_accrual_run' | 'leave_year' | 'manual';
  /** Null only for 'manual': the row's own id is used. */
  sourceId: string | null;
  note?: string;
  createdBy: string | null;
}

export function toEntryDto(_row: typeof leaveBalanceEntries.$inferSelect): LeaveBalanceEntryDto {
  throw new Error('not implemented');
}

@Injectable()
export class LeaveBalancesService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: LeaveCaller,
    private readonly employees: EmployeesService,
    private readonly config: LeaveConfigService,
    @Optional()
    @Inject(LEAVE_CLOCK)
    private readonly clock: () => Date = () => new Date(),
  ) {}

  // For other units (ledger api.md section 9d). The caller opens the transaction.

  balanceOf(
    _tx: DbTransaction,
    _scope: TxScope,
    _employeeId: string,
    _leaveTypeId: string,
    _leaveYearId: string,
  ): Promise<string> {
    throw new Error('not implemented');
  }

  writeEntry(
    _tx: DbTransaction,
    _scope: TxScope,
    _entry: WriteLeaveEntry,
  ): Promise<{ id: string; created: boolean }> {
    throw new Error('not implemented');
  }

  // Routes.

  list(_query: ListLeaveBalancesQuery): Promise<{ items: LeaveBalanceDto[]; total: number }> {
    throw new Error('not implemented');
  }

  entries(
    _employeeId: string,
    _query: ListLeaveBalanceEntriesQuery,
  ): Promise<LeaveBalanceEntryDto[]> {
    throw new Error('not implemented');
  }

  adjust(_body: CreateLeaveAdjustmentBody, _idempotencyKey: string): Promise<LeaveBalanceEntryDto> {
    throw new Error('not implemented');
  }
}
