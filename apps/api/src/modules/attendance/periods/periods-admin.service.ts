import type {
  AttendancePeriodDto,
  ListAttendancePeriodsQuery,
  PeriodReopenRequestBody,
  PeopleVersionBodySchema,
} from '@bos/contracts';
import { Inject, Injectable, Optional } from '@nestjs/common';
import type { z } from 'zod';

import { AuditService } from '../../../platform/audit/audit.service';
import { DB, type Db } from '../../../platform/db/db.module';
import type { DbTransaction, TxScope } from '../../../platform/db/tx';
import { ApprovalsService } from '../../approvals/requests.service';
import { AttendanceCaller } from '../attendance.caller';
import { AttendanceDaysReadService } from '../days/attendance-days-read.service';
import { ATTENDANCE_CLOCK } from '../days/attendance-days.service';
import { AttendancePeriodsService, type AttendancePeriodRow } from './periods.service';

type PeopleVersionBody = z.infer<typeof PeopleVersionBodySchema>;

export const PERIOD_REOPEN_COMMAND = 'attendance.period.reopen_request';

@Injectable()
export class AttendancePeriodsAdminService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: AttendanceCaller,
    private readonly periods: AttendancePeriodsService,
    private readonly daysRead: AttendanceDaysReadService,
    private readonly approvals: ApprovalsService,
    private readonly audit: AuditService,
    @Optional() @Inject(ATTENDANCE_CLOCK) private readonly clock: () => Date = () => new Date(),
  ) {}

  async list(query: ListAttendancePeriodsQuery): Promise<AttendancePeriodDto[]> {
    void query;
    await Promise.resolve();
    throw new Error('not implemented');
  }

  async ensure(query: ListAttendancePeriodsQuery): Promise<AttendancePeriodDto[]> {
    void query;
    await Promise.resolve();
    throw new Error('not implemented');
  }

  async lock(id: string, body: PeopleVersionBody): Promise<AttendancePeriodDto> {
    void id;
    void body;
    await Promise.resolve();
    throw new Error('not implemented');
  }

  async requestReopen(
    id: string,
    body: PeriodReopenRequestBody,
    idempotencyKey: string,
  ): Promise<AttendancePeriodDto> {
    void id;
    void body;
    void idempotencyKey;
    await Promise.resolve();
    throw new Error('not implemented');
  }

  async toDto(
    tx: DbTransaction,
    scope: TxScope,
    row: AttendancePeriodRow,
    names?: ReadonlyMap<string, string>,
  ): Promise<AttendancePeriodDto> {
    void tx;
    void scope;
    void row;
    void names;
    await Promise.resolve();
    throw new Error('not implemented');
  }
}
