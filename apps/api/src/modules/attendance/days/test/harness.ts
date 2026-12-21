import { attendanceDays, attendanceRecalcQueue, scoped } from '@bos/db';
import { and, eq, gte, inArray, lte, type SQL } from 'drizzle-orm';

import {
  READ_ONLY,
  systemActor,
  withTx,
  type DbTransaction,
  type TxScope,
} from '../../../../platform/db/tx';
import { LeaveRequestsReadService } from '../../../leave/requests/leave-requests-read.service';
import { WorkCalendarService } from '../../../work-calendar/work-calendar.service';
import { AttendancePeriodsService } from '../../periods/periods.service';
import { ShiftsService } from '../../shifts/shifts.service';
import type { AttendanceWorld } from '../../test/harness';
import {
  AttendanceDayInputsService,
  devicePunchSource,
  webCheckinSource,
} from '../attendance-day-inputs';
import type { AttendanceDaysReadService } from '../attendance-days-read.service';
import { AttendanceDaysService } from '../attendance-days.service';

export interface BuildDaysServiceOptions {
  shifts?: ShiftsService;
  calendar?: WorkCalendarService;
  inputs?: AttendanceDayInputsService;
  periods?: Pick<AttendancePeriodsService, 'lockedDays'>;
  withDefaultSources?: boolean;
}

export function buildDaysService(
  world: AttendanceWorld,
  clock: () => Date,
  opts: BuildDaysServiceOptions = {},
): {
  service: AttendanceDaysService;
  calendar: WorkCalendarService;
  shifts: ShiftsService;
  inputs: AttendanceDayInputsService;
} {
  const caller = world.caller(world.userA1);
  const calendar = opts.calendar ?? new WorkCalendarService(world.db, caller);
  if (!opts.calendar) {
    calendar.registerGenderLookup({ genderOf: () => Promise.resolve(null) });
  }
  const inputs = opts.inputs ?? new AttendanceDayInputsService();
  if (!opts.inputs && opts.withDefaultSources !== false) {
    inputs.registerPunchSource(devicePunchSource());
    inputs.registerPunchSource(webCheckinSource());
  }
  const shifts = opts.shifts ?? new ShiftsService(world.db, caller, clock);
  const service = new AttendanceDaysService(
    world.db,
    caller,
    shifts,
    calendar,
    new LeaveRequestsReadService(world.db),
    inputs,
    (opts.periods ?? new AttendancePeriodsService()) as AttendancePeriodsService,
    clock,
  );
  return { service, calendar, shifts, inputs };
}

export interface ClearDaysOptions {
  employeeIds?: readonly string[];
  from?: string;
  to?: string;
}

export async function deleteDaysAndQueueInTx(
  tx: DbTransaction,
  scope: TxScope,
  opts: ClearDaysOptions = {},
): Promise<void> {
  const dayParts: SQL[] = [];
  const queueParts: SQL[] = [];
  if (opts.employeeIds && opts.employeeIds.length > 0) {
    dayParts.push(
      opts.employeeIds.length === 1
        ? eq(attendanceDays.employeeId, opts.employeeIds[0]!)
        : inArray(attendanceDays.employeeId, [...opts.employeeIds]),
    );
    queueParts.push(
      opts.employeeIds.length === 1
        ? eq(attendanceRecalcQueue.employeeId, opts.employeeIds[0]!)
        : inArray(attendanceRecalcQueue.employeeId, [...opts.employeeIds]),
    );
  }
  if (opts.from !== undefined && opts.to !== undefined && opts.from === opts.to) {
    dayParts.push(eq(attendanceDays.workDate, opts.from));
    queueParts.push(eq(attendanceRecalcQueue.workDate, opts.from));
  } else {
    if (opts.from !== undefined) {
      dayParts.push(gte(attendanceDays.workDate, opts.from));
      queueParts.push(gte(attendanceRecalcQueue.workDate, opts.from));
    }
    if (opts.to !== undefined) {
      dayParts.push(lte(attendanceDays.workDate, opts.to));
      queueParts.push(lte(attendanceRecalcQueue.workDate, opts.to));
    }
  }
  const dayPred = dayParts.length > 0 ? and(...dayParts) : undefined;
  const queuePred = queueParts.length > 0 ? and(...queueParts) : undefined;
  await tx.delete(attendanceDays).where(scoped(scope).where(attendanceDays, dayPred));
  await tx
    .delete(attendanceRecalcQueue)
    .where(scoped(scope).where(attendanceRecalcQueue, queuePred));
}

export async function clearDaysAndQueue(
  world: AttendanceWorld,
  scope: TxScope,
  opts: ClearDaysOptions = {},
): Promise<void> {
  await withTx(world.ownerDb, scope, systemActor('test'), (tx) =>
    deleteDaysAndQueueInTx(tx, scope, opts),
  );
}

export function readDays(
  world: AttendanceWorld,
  reads: AttendanceDaysReadService,
  scope: TxScope,
  from: string,
  to: string,
  employeeIds?: string[],
) {
  const actor = world.caller(world.userA1).current().actor;
  return withTx(
    world.db,
    scope,
    actor,
    (tx) => reads.daysBetween(tx, scope, from, to, employeeIds),
    READ_ONLY,
  );
}
