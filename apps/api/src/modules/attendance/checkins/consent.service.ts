import type {
  AcceptConsentBody,
  AttendanceConsentStateDto,
} from '@bos/contracts';
import { attendanceConsents } from '@bos/db';
import { Inject, Injectable } from '@nestjs/common';

import type { Db, DbTransaction } from '../../../platform/db/db.module';
import { DB } from '../../../platform/db/db.module';
import type { TxScope } from '../../../platform/db/tx';
import { AttendanceCaller } from '../attendance.caller';
import { EmployeesService } from '../../employees/employees.service';

export interface ConsentText {
  text: string;
  version: number;
  sha256: string;
}

@Injectable()
export class AttendanceConsentService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: AttendanceCaller,
    private readonly employees: EmployeesService,
  ) {}

  state(): Promise<AttendanceConsentStateDto> {
    throw new Error('not implemented');
  }

  accept(_body: AcceptConsentBody): Promise<AttendanceConsentStateDto> {
    throw new Error('not implemented');
  }

  withdraw(): Promise<AttendanceConsentStateDto> {
    throw new Error('not implemented');
  }

  currentText(_tx: DbTransaction, _scope: TxScope): Promise<ConsentText | null> {
    void attendanceConsents;
    throw new Error('not implemented');
  }

  liveConsent(
    _tx: DbTransaction,
    _scope: TxScope,
    _employeeId: string,
    _version: number,
  ): Promise<typeof attendanceConsents.$inferSelect | null> {
    throw new Error('not implemented');
  }

  stateIn(
    _tx: DbTransaction,
    _scope: TxScope,
    _userId: string,
  ): Promise<AttendanceConsentStateDto> {
    throw new Error('not implemented');
  }
}
