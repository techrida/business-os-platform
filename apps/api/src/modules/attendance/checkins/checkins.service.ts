import type {
  AcceptConsentBody,
  AttachCheckinPhotoBody,
  AttendanceCheckinDto,
  AttendanceTodayDto,
  CheckinPolicy,
  CreateCheckinBody,
} from '@bos/contracts';
import { attendanceCheckins } from '@bos/db';
import { Inject, Injectable, Optional } from '@nestjs/common';

import type { Principal, ResourceRef } from '../../../platform/authz/can';
import { DB, type Db, type DbTransaction } from '../../../platform/db/db.module';
import type { TxScope } from '../../../platform/db/tx';
import { RetentionService } from '../../people-retention/retention.service';
import { EmployeesService } from '../../employees/employees.service';
import { AttendanceCaller } from '../attendance.caller';
import { ATTENDANCE_CLOCK, type AttendanceClock, systemClock } from '../attendance.clock';
import { AttendanceConsentService } from './consent.service';

export interface CollectionState {
  policy: CheckinPolicy;
  collectsPhoto: boolean;
  collectsLocation: boolean;
}

@Injectable()
export class AttendanceCheckinsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: AttendanceCaller,
    private readonly employees: EmployeesService,
    private readonly consent: AttendanceConsentService,
    private readonly retention: RetentionService,
    @Optional() @Inject(ATTENDANCE_CLOCK) private readonly clock: AttendanceClock = systemClock,
  ) {}

  create(_body: CreateCheckinBody, _idempotencyKey: string): Promise<AttendanceCheckinDto> {
    throw new Error('not implemented');
  }

  today(): Promise<AttendanceTodayDto> {
    throw new Error('not implemented');
  }

  attachPhoto(_id: string, _body: AttachCheckinPhotoBody): Promise<AttendanceCheckinDto> {
    throw new Error('not implemented');
  }

  collection(_tx: DbTransaction, _scope: TxScope): Promise<CollectionState> {
    throw new Error('not implemented');
  }

  lastToday(
    _tx: DbTransaction,
    _scope: TxScope,
    _employeeId: string,
    _workDate: string,
  ): Promise<typeof attendanceCheckins.$inferSelect | null> {
    throw new Error('not implemented');
  }
}

export function canSeeCheckinPrivate(_principal: Principal | undefined, _ref: ResourceRef): boolean {
  throw new Error('not implemented');
}

export function toCheckinDto(
  _row: typeof attendanceCheckins.$inferSelect,
  _showPrivate: boolean,
): AttendanceCheckinDto {
  throw new Error('not implemented');
}
