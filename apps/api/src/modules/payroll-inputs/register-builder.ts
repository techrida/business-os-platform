import type { RegisterException, RegisterLine } from '@bos/people-rules';
import { Injectable } from '@nestjs/common';

import type { DbTransaction, TxScope } from '../../platform/db/tx';
import { AttendanceDaysReadService } from '../attendance/days/attendance-days-read.service';
import type { AttendancePeriodRef } from '../attendance/periods/periods.service';
import { ShiftsService } from '../attendance/shifts/shifts.service';
import { ExpensePayoutPort } from '../expenses/handoffs/expense-payout.port';
import { AdvancesService } from '../expenses/advances/travel-advances.service';
import { LeaveRequestsReadService } from '../leave/requests/leave-requests-read.service';
import { WorkCalendarService } from '../work-calendar/work-calendar.service';

export interface BuiltRegister {
  lines: (RegisterLine & { sourceSnapshot: Record<string, unknown> })[];
  exceptions: RegisterException[];
}

@Injectable()
export class PayrollRegisterBuilder {
  constructor(
    private readonly days: AttendanceDaysReadService,
    private readonly leave: LeaveRequestsReadService,
    private readonly calendar: WorkCalendarService,
    private readonly payouts: ExpensePayoutPort,
    private readonly advances: AdvancesService,
    private readonly shifts: ShiftsService,
  ) {}

  /** Reads every source of one period and returns the lines and exceptions. The caller opens the transaction. */
  build(tx: DbTransaction, scope: TxScope, period: AttendancePeriodRef): Promise<BuiltRegister> {
    void tx;
    void scope;
    void period;
    throw new Error('not implemented');
  }
}
