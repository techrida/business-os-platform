import type { AttendanceExceptionDto, ListAttendanceExceptionsQuery } from '@bos/contracts';
import { Inject, Injectable } from '@nestjs/common';

import { DB, type Db } from '../../../platform/db/db.module';
import { AttendanceCaller } from '../attendance.caller';

@Injectable()
export class AttendanceExceptionsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: AttendanceCaller,
  ) {}

  list(_query: ListAttendanceExceptionsQuery): Promise<AttendanceExceptionDto[]> {
    void this.db;
    void this.caller;
    throw new Error('not implemented');
  }
}
