import { Inject, Injectable, Optional } from '@nestjs/common';

import { can, type Principal } from '../../platform/authz/can';
import { DB, type Db } from '../../platform/db/db.module';
import { READ_ONLY, withTx } from '../../platform/db/tx';
import { kathmanduDay } from '../invoices/invoice-support';
import type { MyWorkProvider, MyWorkTile } from '../me/work-summary.ports';
import { AttendanceCaller } from './attendance.caller';
import { ATTENDANCE_CLOCK, type AttendanceClock, systemClock } from './attendance.clock';
import { kathmanduClock } from './checkins/checkins.rules';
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

  async summaryFor(principal: Principal, employeeId: string | null): Promise<MyWorkTile | null> {
    if (employeeId === null || !can(principal, 'attendance.checkin').allowed) return null;
    const { scope, actor } = this.caller.current();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        if ((await this.consent.currentText(tx, scope)) === null) return null;
        const last = await this.checkins.lastToday(
          tx,
          scope,
          employeeId,
          kathmanduDay(this.clock()),
        );
        const headline =
          last === null
            ? 'Not checked in'
            : last.direction === 'in'
              ? `Checked in at ${kathmanduClock(last.serverTime)}`
              : `Checked out at ${kathmanduClock(last.serverTime)}`;
        return {
          key: 'attendance',
          title: 'Attendance',
          headline,
          lines: [],
          links: [
            {
              label: last?.direction === 'in' ? 'Check out' : 'Check in',
              href: '/attendance/check-in',
            },
          ],
        };
      },
      READ_ONLY,
    );
  }
}
