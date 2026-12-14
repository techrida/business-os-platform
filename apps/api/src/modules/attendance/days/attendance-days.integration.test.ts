// H20 service integration checks on a real Postgres database. The app role exercises RLS and the worker drain;
// the attendance world supplies fixed identities and an owner connection for fixture cleanup.
import 'reflect-metadata';

import { attendanceDays, attendanceRecalcQueue, scoped } from '@bos/db';
import { drizzle } from 'drizzle-orm/node-postgres';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { systemActor, withTx } from '../../../platform/db/tx';
import { LeaveRequestsReadService } from '../../leave/requests/leave-requests-read.service';
import { WorkCalendarService } from '../../work-calendar/work-calendar.service';
import { AttendanceDaysReadService } from './attendance-days-read.service';
import { AttendanceDaysService } from './attendance-days.service';
import { AttendanceDayInputsService, devicePunchSource, webCheckinSource } from './attendance-day-inputs';
import { attendanceWorld, type AttendanceWorld } from '../test/harness';
import { ShiftsService } from '../shifts/shifts.service';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const day = '2026-12-07';
const fixedClock = () => new Date('2026-12-09T06:00:00.000Z');
let world: AttendanceWorld;
let service: AttendanceDaysService;
let reads: AttendanceDaysReadService;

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
  reads = new AttendanceDaysReadService(
    world.db,
    caller,
    null as never,
    null as never,
    service,
    fixedClock,
  );
});

beforeEach(async () => {
  await withTx(world.ownerDb, world.scopeA1, systemActor('test'), async (tx) => {
    await tx.delete(attendanceDays).where(scoped(world.scopeA1).where(attendanceDays, and(
      eq(attendanceDays.employeeId, world.employeeIds.e1), eq(attendanceDays.workDate, day),
    )));
    await tx.delete(attendanceRecalcQueue).where(scoped(world.scopeA1).where(attendanceRecalcQueue, and(
      eq(attendanceRecalcQueue.employeeId, world.employeeIds.e1), eq(attendanceRecalcQueue.workDate, day),
    )));
  });
});

afterAll(async () => {
  await world?.close();
});

async function queueAndDrain(): Promise<number> {
  const scope = world.scopeA1;
  const caller = world.caller(world.userA1).current();
  await withTx(world.db, scope, caller.actor, async (tx) => {
    await tx.insert(attendanceRecalcQueue).values({
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
      employeeId: world.employeeIds.e1,
      workDate: day,
      reason: 'manual',
    });
  });
  return drainBatch();
}

async function drainBatch(): Promise<number> {
  const scope = world.scopeA1;
  const actor = world.caller(world.userA1).current().actor;
  return withTx(world.db, scope, actor, (tx) => service.drainBatch(tx, scope, fixedClock()));
}

describe('attendance days worker and read port', () => {
  it('W1 drains a queued day into the derived attendance record', async () => {
    await expect(queueAndDrain()).resolves.toBe(1);
    const result = await withTx(
      world.db,
      world.scopeA1,
      world.caller(world.userA1).current().actor,
      (tx) => reads.daysBetween(tx, world.scopeA1, day, day, [world.employeeIds.e1]),
    );
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      employeeId: world.employeeIds.e1,
      workDate: day,
      status: 'absent',
      workedMinutes: 0,
      exceptionCodes: ['absent_without_leave', 'no_shift', 'calendar_unpublished'],
    });
  });

  it('W3 recalculation keeps the derived values stable and empties the queue', async () => {
    await queueAndDrain();
    const before = await world.ownerPool.query(
      'SELECT id, status, worked_minutes, exception_codes FROM app.attendance_days WHERE tenant_id = $1 AND organization_id = $2 AND employee_id = $3 AND work_date = $4',
      [world.scopeA1.tenantId, world.scopeA1.organizationId, world.employeeIds.e1, day],
    );
    expect(before.rowCount).toBe(1);
    const count = await world.ownerPool.query<{ n: string }>(
      "SELECT count(*)::text AS n FROM audit.audit_events WHERE entity_id = $1 AND action LIKE 'attendance_days.%'",
      [(before.rows[0] as { id: string }).id],
    );
    const events = count.rows[0]?.n;
    await queueAndDrain();
    const after = await world.ownerPool.query(
      'SELECT id, status, worked_minutes, exception_codes FROM app.attendance_days WHERE tenant_id = $1 AND organization_id = $2 AND employee_id = $3 AND work_date = $4',
      [world.scopeA1.tenantId, world.scopeA1.organizationId, world.employeeIds.e1, day],
    );
    expect(after.rows[0]).toEqual(before.rows[0]);
    const eventsAfter = await world.ownerPool.query<{ n: string }>(
      "SELECT count(*)::text AS n FROM audit.audit_events WHERE entity_id = $1 AND action LIKE 'attendance_days.%'",
      [(after.rows[0] as { id: string }).id],
    );
    expect(eventsAfter.rows[0]?.n).toBe(events);
    await expect(drainBatch()).resolves.toBe(0);
  });

  it('W11 reads days and queued counts with optional employee filters', async () => {
    await queueAndDrain();
    const scope = world.scopeA1;
    const actor = world.caller(world.userA1).current().actor;
    await withTx(world.db, scope, actor, async (tx) => {
      expect(await reads.daysBetween(tx, scope, day, day)).toHaveLength(1);
      expect(await reads.daysBetween(tx, scope, day, day, [])).toEqual([]);
      expect(await reads.queuedCountBetween(tx, scope, day, day)).toBe(0);
      await tx.insert(attendanceRecalcQueue).values({
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
        employeeId: world.employeeIds.e1,
        workDate: day,
        reason: 'manual',
      }).onConflictDoNothing();
      expect(await reads.queuedCountBetween(tx, scope, day, day)).toBe(1);
    });
  });
});
