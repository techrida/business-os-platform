import type { AttendanceCheckinDto } from '@bos/contracts';
import { Inject, Injectable, Optional } from '@nestjs/common';

import type { Principal } from '../../platform/authz/principal';
import { DB, type Db } from '../../platform/db/db.module';
import type { MyWorkProvider, MyWorkTile } from '../me/work-summary.ports';
import { AttendanceCaller } from './attendance.caller';
import { ATTENDANCE_CLOCK, type AttendanceClock, systemClock } from './attendance.clock';
import { AttendanceConsentService } from './checkins/consent.service';
import { AttendanceCheckinsService } from './checkins/checkins.service';

@Injectable()
export class AttendanceTileProvider implements MyWorkProvider {
  readonly key = 'attendance' as const;

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: AttendanceCaller,
    private readonly consent: AttendanceConsentService,
    private readonly checkins: AttendanceCheckinsService,
    @Optional() @Inject(ATTENDANCE_CLOCK) private readonly clock: AttendanceClock = systemClock,
  ) {}

  summaryFor(_principal: Principal, _employeeId: string | null): Promise<MyWorkTile | null> {
    void this.clock;
    void (null as AttendanceCheckinDto | null);
    throw new Error('not implemented');
  }
}
