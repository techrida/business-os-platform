// H20 manual recalculation API service checks on a real Postgres database. Route authorization is exercised by the
// controller guard in the API suite; this file proves range, future-day and period-lock behavior.
import 'reflect-metadata';

import { attendanceRecalcQueue, scoped } from '@bos/db';
import { drizzle } from 'drizzle-orm/node-postgres';
import { and, gte, lte } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { systemActor, withTx } from '../../../platform/db/tx';
import { LeaveRequestsReadService } from '../../leave/requests/leave-requests-read.service';
import { WorkCalendarService } from '../../work-calendar/work-calendar.service';
import { AttendanceDayInputsService, devicePunchSource, webCheckinSource } from './attendance-day-inputs';
import { AttendanceDaysService } from './attendance-days.service';
import { attendanceWorld, type AttendanceWorld } from '../test/harness';
import { ShiftsService } from '../shifts/shifts.service';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const today = '2026-12-09';
const callerDate = { from: '2026-12-01', to: '2026-12-07' };
const fixedClock = () => new Date('2026-12-09T06:00:00.000Z');
let world: AttendanceWorld;
let service: AttendanceDaysService;

beforeAll(async () => {
  world = await attendanceWorld(drizzle);
  const caller = world.caller(world.userA1);
  const calendar = new WorkCalendarService(world.db, caller);
  calendar.registerGenderLookup({ genderOf: async () => null });
  const inputs = new AttendanceDayInputsService();
  inputs.registerPunchSource(devicePunchSource());
  inputs.registerPunchSource(webCheckinSource());
  service = new AttendanceDaysService(
    world.db,
    caller,
    new ShiftsService(world.db, caller, fixedClock),
    calendar,
    new LeaveRequestsReadService(world.db),
    inputs,
    fixedClock,
  );
});

afterAll(async () => {
  await world?.close();
});

describe('attendance day recalculation API', () => {
  it('A3 queues a bounded range and refuses future, long and locked ranges', async () => {
    await withTx(world.ownerDb, world.scopeA1, systemActor('test'), async (tx) => {
      await tx.delete(attendanceRecalcQueue).where(scoped(world.scopeA1).where(attendanceRecalcQueue, and(
        gte(attendanceRecalcQueue.workDate, callerDate.from),
        lte(attendanceRecalcQueue.workDate, callerDate.to),
      )));
    });

    await expect(service.queueRange(callerDate)).resolves.toEqual({ queued: 14 });
    const queued = await world.queueRows(world.scopeA1);
    expect(queued).toHaveLength(14);
    expect(new Set(queued.map((row) => row.employeeId))).toEqual(
      new Set([world.employeeIds.e1, world.employeeIds.e2]),
    );
    await expect(service.queueRange({ from: today, to: '2026-12-10' })).rejects.toMatchObject({
      status: 400,
      response: { message: 'Days in the future cannot be recalculated' },
    });
    await expect(service.queueRange({ from: '2026-10-01', to: '2026-12-07' })).rejects.toMatchObject({
      status: 400,
      response: { message: 'Choose a range of 62 days or fewer' },
    });

    const locked = new AttendanceDaysService(
      world.db,
      world.caller(world.userA1),
      new ShiftsService(world.db, world.caller(world.userA1), fixedClock),
      new WorkCalendarService(world.db, world.caller(world.userA1)),
      new LeaveRequestsReadService(world.db),
      new AttendanceDayInputsService(),
      fixedClock,
    );
    locked.registerLockCheck({ lockedDays: async () => new Set(['2026-12-07']) });
    await expect(locked.queueRange({ from: '2026-12-07', to: '2026-12-07' })).rejects.toMatchObject({
      status: 409,
      response: { code: 'period_locked' },
    });
  });
});
