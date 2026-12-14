import { Inject, Injectable, Optional } from '@nestjs/common';
import type { LeaveTeamCalendarDto, LeaveTeamCalendarQuery } from '@bos/contracts';

import { DB, type Db, type DbTransaction } from '../../../platform/db/db.module';
import type { TxScope } from '../../../platform/db/tx';
import { EmployeesService } from '../../employees/employees.service';
import { ReportingLineService } from '../../employees/structure/reporting-line.service';
import { WorkCalendarService } from '../../work-calendar/work-calendar.service';
import { LeaveCaller } from '../leave.caller';
import { LeaveConflictsService } from './leave-conflicts';

export const LEAVE_TEAM_CLOCK = Symbol('LEAVE_TEAM_CLOCK');

@Injectable()
export class LeaveTeamCalendarService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: LeaveCaller,
    private readonly employees: EmployeesService,
    private readonly reporting: ReportingLineService,
    private readonly calendar: WorkCalendarService,
    private readonly conflicts: LeaveConflictsService,
    @Optional() @Inject(LEAVE_TEAM_CLOCK) private readonly clock: () => Date = () => new Date(),
  ) {}

  month(query: LeaveTeamCalendarQuery): Promise<LeaveTeamCalendarDto> {
    void query;
    void this.db;
    void this.caller;
    void this.employees;
    void this.reporting;
    void this.calendar;
    void this.conflicts;
    void this.clock;
    void ({} as TxScope);
    void ({} as DbTransaction);
    throw new Error('not implemented');
  }
}
