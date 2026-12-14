// H20 service integration checks on a real Postgres database. The app role exercises RLS and the worker drain;
// the attendance world supplies fixed identities and an owner connection for fixture cleanup.
import 'reflect-metadata';

import {
  attendanceCheckins,
  attendanceConsents,
  attendanceDays,
  attendanceRecalcQueue,
  employees,
  holidays,
  leaveRequests,
  leaveTypes,
  scoped,
} from '@bos/db';
import { drizzle } from 'drizzle-orm/node-postgres';
import { and, eq, gte, inArray, lte } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { systemActor, withTx } from '../../../platform/db/tx';
import { enqueueAttendanceRecalc } from '../../employees/attendance-recalc';
import { LeaveRequestsReadService } from '../../leave/requests/leave-requests-read.service';
import { WorkCalendarService } from '../../work-calendar/work-calendar.service';
import { AttendanceDaysReadService } from './attendance-days-read.service';
import { AttendanceDaysService } from './attendance-days.service';
import {
  AttendanceDayInputsService,
  devicePunchSource,
  webCheckinSource,
} from './attendance-day-inputs';
import { attendanceCalendarListener } from './attendance-calendar.listener';
import { attendanceWorld, type AttendanceWorld } from '../test/harness';
import { ShiftAssignmentsService } from '../shifts/shift-assignments.service';
import { ShiftsService } from '../shifts/shifts.service';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const day = '2026-12-07';
const fixedClock = () => new Date('2026-12-09T06:00:00.000Z');
let world: AttendanceWorld;
let service: AttendanceDaysService;
let reads: AttendanceDaysReadService;
let calendar: WorkCalendarService;
let shifts: ShiftsService;

beforeAll(async () => {
  world = await attendanceWorld(drizzle);
  const caller = world.caller(world.userA1);
  calendar = new WorkCalendarService(world.db, caller);
  calendar.registerGenderLookup({ genderOf: () => Promise.resolve(null) });
  const inputs = new AttendanceDayInputsService();
  inputs.registerPunchSource(devicePunchSource());
  inputs.registerPunchSource(webCheckinSource());
  shifts = new ShiftsService(world.db, caller, fixedClock);
  service = new AttendanceDaysService(
    world.db,
    caller,
    shifts,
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
    await tx
      .delete(attendanceDays)
      .where(
        scoped(world.scopeA1).where(
          attendanceDays,
          and(
            eq(attendanceDays.employeeId, world.employeeIds.e1),
            eq(attendanceDays.workDate, day),
          ),
        ),
      );
    await tx
      .delete(attendanceRecalcQueue)
      .where(
        scoped(world.scopeA1).where(
          attendanceRecalcQueue,
          and(
            eq(attendanceRecalcQueue.employeeId, world.employeeIds.e1),
            eq(attendanceRecalcQueue.workDate, day),
          ),
        ),
      );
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
      await tx
        .insert(attendanceRecalcQueue)
        .values({
          tenantId: scope.tenantId,
          organizationId: scope.organizationId,
          employeeId: world.employeeIds.e1,
          workDate: day,
          reason: 'manual',
        })
        .onConflictDoNothing();
      expect(await reads.queuedCountBetween(tx, scope, day, day)).toBe(1);
    });
  });

  it('W4 a corrected device mapping recomputes the employee day from its input source', async () => {
    const scope = world.scopeA1;
    const mappedDay = '2026-12-08';
    let mappingFixed = false;
    const inputs = new AttendanceDayInputsService();
    inputs.registerPunchSource({
      key: 'device_punch',
      punchesFor() {
        return Promise.resolve(
          mappingFixed
            ? [
                {
                  source: 'device_punch',
                  id: 'mapping-in',
                  at: '2026-12-08T03:15:00.000Z',
                  direction: null,
                  label: 'Device Front door',
                  photoMissing: false,
                },
                {
                  source: 'device_punch',
                  id: 'mapping-out',
                  at: '2026-12-08T11:15:00.000Z',
                  direction: null,
                  label: 'Device Front door',
                  photoMissing: false,
                },
              ]
            : [],
        );
      },
    });
    const mappingService = new AttendanceDaysService(
      world.db,
      world.caller(world.userA1),
      shifts,
      calendar,
      new LeaveRequestsReadService(world.db),
      inputs,
      fixedClock,
    );
    const actor = world.caller(world.userA1).current().actor;
    await withTx(world.ownerDb, scope, systemActor('test'), async (tx) => {
      await tx
        .delete(attendanceDays)
        .where(
          scoped(scope).where(
            attendanceDays,
            and(
              eq(attendanceDays.employeeId, world.employeeIds.e1),
              eq(attendanceDays.workDate, mappedDay),
            ),
          ),
        );
      await tx
        .delete(attendanceRecalcQueue)
        .where(
          scoped(scope).where(
            attendanceRecalcQueue,
            and(
              eq(attendanceRecalcQueue.employeeId, world.employeeIds.e1),
              eq(attendanceRecalcQueue.workDate, mappedDay),
            ),
          ),
        );
      await enqueueAttendanceRecalc(
        tx,
        scope,
        [{ employeeId: world.employeeIds.e1, workDate: mappedDay }],
        'mapping',
      );
    });
    await withTx(world.db, scope, actor, (tx) =>
      mappingService.drainBatch(tx, scope, fixedClock()),
    );
    expect(
      (
        await withTx(world.db, scope, actor, (tx) =>
          reads.daysBetween(tx, scope, mappedDay, mappedDay, [world.employeeIds.e1]),
        )
      )[0]?.status,
    ).toBe('absent');

    mappingFixed = true;
    await withTx(world.ownerDb, scope, systemActor('test'), (tx) =>
      enqueueAttendanceRecalc(
        tx,
        scope,
        [{ employeeId: world.employeeIds.e1, workDate: mappedDay }],
        'mapping',
      ),
    );
    await withTx(world.db, scope, actor, (tx) =>
      mappingService.drainBatch(tx, scope, fixedClock()),
    );
    expect(
      (
        await withTx(world.db, scope, actor, (tx) =>
          reads.daysBetween(tx, scope, mappedDay, mappedDay, [world.employeeIds.e1]),
        )
      )[0]?.status,
    ).toBe('present');
  });

  it('W2/W7 web source metadata stays safe when a queued morning day recomputes a night shift', async () => {
    const scope = world.scopeA1;
    const night = '2026-11-30';
    const morning = '2026-12-01';
    const shift = await shifts.create({
      name: 'H20 night shift',
      startTime: '22:00',
      endTime: '06:00',
      breakMinutes: 30,
      graceInMinutes: 10,
      graceOutMinutes: 10,
      fullDayMinutes: 450,
      halfDayMinutes: 225,
      overtimeAfterMinutes: null,
    });
    const assignments = new ShiftAssignmentsService(
      world.db,
      world.caller(world.userA1),
      shifts,
      world.employees,
      fixedClock,
    );
    await assignments.create({
      employeeId: world.employeeIds.e1,
      shiftId: shift.id,
      weekdays: [1],
      effectiveFrom: night,
      effectiveTo: night,
    });
    const actor = world.caller(world.userA1).current().actor;
    await withTx(world.ownerDb, scope, systemActor('test'), async (tx) => {
      await tx
        .delete(attendanceDays)
        .where(
          scoped(scope).where(
            attendanceDays,
            and(
              eq(attendanceDays.employeeId, world.employeeIds.e1),
              gte(attendanceDays.workDate, night),
              lte(attendanceDays.workDate, morning),
            ),
          ),
        );
      await tx
        .delete(attendanceRecalcQueue)
        .where(
          scoped(scope).where(
            attendanceRecalcQueue,
            and(
              eq(attendanceRecalcQueue.employeeId, world.employeeIds.e1),
              gte(attendanceRecalcQueue.workDate, night),
              lte(attendanceRecalcQueue.workDate, morning),
            ),
          ),
        );
      const [consent] = await tx
        .insert(attendanceConsents)
        .values({
          tenantId: scope.tenantId,
          organizationId: scope.organizationId,
          employeeId: world.employeeIds.e1,
          consentVersion: 1,
          textSha256: 'b'.repeat(64),
        })
        .returning({ id: attendanceConsents.id });
      if (!consent) throw new Error('night shift consent fixture was not inserted');
      await tx.insert(attendanceCheckins).values([
        {
          tenantId: scope.tenantId,
          organizationId: scope.organizationId,
          employeeId: world.employeeIds.e1,
          direction: 'in',
          serverTime: new Date('2026-11-30T16:10:00.000Z'),
          workDate: night,
          locationStatus: 'not_collected',
          photoStatus: 'not_collected',
          workMode: 'office',
          consentId: consent.id,
        },
        {
          tenantId: scope.tenantId,
          organizationId: scope.organizationId,
          employeeId: world.employeeIds.e1,
          direction: 'out',
          serverTime: new Date('2026-12-01T00:20:00.000Z'),
          workDate: morning,
          locationStatus: 'not_collected',
          photoStatus: 'not_collected',
          workMode: 'office',
          consentId: consent.id,
        },
      ]);
      await tx.insert(attendanceRecalcQueue).values({
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
        employeeId: world.employeeIds.e1,
        workDate: morning,
        reason: 'checkin',
      });
    });
    await withTx(world.db, scope, actor, (tx) => service.drainBatch(tx, scope, fixedClock()));
    const rows = await withTx(world.db, scope, actor, (tx) =>
      reads.daysBetween(tx, scope, night, morning, [world.employeeIds.e1]),
    );
    expect(rows.find((row) => row.workDate === night)).toMatchObject({
      status: 'present',
      workedMinutes: 460,
    });
    const sources = await withTx(world.db, scope, actor, (tx) =>
      tx
        .select({ workDate: attendanceDays.workDate, sources: attendanceDays.sources })
        .from(attendanceDays)
        .where(
          scoped(scope).where(
            attendanceDays,
            and(
              eq(attendanceDays.employeeId, world.employeeIds.e1),
              gte(attendanceDays.workDate, night),
              lte(attendanceDays.workDate, morning),
            ),
          ),
        ),
    );
    expect(sources.find((row) => row.workDate === morning)?.sources).toEqual([]);
    const nightSources = sources.find((row) => row.workDate === night)?.sources as Record<
      string,
      unknown
    >[];
    expect(nightSources).toHaveLength(2);
    expect(nightSources.every((source) => source.kind === 'web_checkin')).toBe(true);
    expect(
      nightSources.every((source) => !('latitude' in source) && !('photoDocumentId' in source)),
    ).toBe(true);
  });

  it('W5 a holiday calendar change queues and recomputes the day', async () => {
    const scope = world.scopeA1;
    const actor = world.caller(world.userA1).current().actor;
    const calendar = new WorkCalendarService(world.db, world.caller(world.userA1));
    calendar.registerGenderLookup({ genderOf: () => Promise.resolve(null) });
    calendar.registerChangeListener(attendanceCalendarListener(fixedClock));
    await withTx(world.ownerDb, scope, systemActor('test'), async (tx) => {
      await tx.delete(attendanceRecalcQueue).where(scoped(scope).where(attendanceRecalcQueue));
      const calendarId = await calendar.ensureDefaultCalendar(tx, scope);
      await tx.insert(holidays).values({
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
        calendarId,
        holidayDate: day,
        name: 'H20 test holiday',
        kind: 'public',
        audience: 'all',
        halfDay: false,
        bsYear: 2083,
        createdBy: world.userA1,
      });
      await calendar.notifyChange(tx, scope, { kind: 'holiday', from: day, to: day });
    });
    expect(
      (await world.queueRows(scope)).some(
        (row) => row.employeeId === world.employeeIds.e1 && row.workDate === day,
      ),
    ).toBe(true);
    await withTx(world.db, scope, actor, (tx) => service.drainBatch(tx, scope, fixedClock()));
    const row = await withTx(world.db, scope, actor, (tx) =>
      reads.daysBetween(tx, scope, day, day, [world.employeeIds.e1]),
    );
    expect(row[0]).toMatchObject({ status: 'holiday', dayKind: 'holiday' });
  });

  it('W6 cancelled approved leave recomputes the day and removes its source', async () => {
    const scope = world.scopeA1;
    const leaveDay = '2026-12-08';
    const actor = world.caller(world.userA1).current().actor;
    let requestId = '';
    await withTx(world.ownerDb, scope, systemActor('test'), async (tx) => {
      const [leaveType] = await tx
        .insert(leaveTypes)
        .values({
          tenantId: scope.tenantId,
          organizationId: scope.organizationId,
          key: 'h20_test_leave',
          name: 'H20 test leave',
          status: 'active',
          createdBy: world.userA1,
        })
        .returning({ id: leaveTypes.id });
      if (!leaveType) throw new Error('leave type fixture was not inserted');
      const [request] = await tx
        .insert(leaveRequests)
        .values({
          tenantId: scope.tenantId,
          organizationId: scope.organizationId,
          number: 'H20-' + world.employeeIds.e1.slice(0, 8),
          employeeId: world.employeeIds.e1,
          leaveTypeId: leaveType.id,
          startDate: leaveDay,
          endDate: leaveDay,
          daysCounted: '1.00',
          calendarSnapshot: {
            calendarId: '00000000-0000-4000-8000-000000000020',
            days: [{ date: leaveDay, kind: 'workday', counted: '1.00' }],
            holidayRevisions: [],
          },
          status: 'approved',
          filedBy: world.userA1,
        })
        .returning({ id: leaveRequests.id });
      if (!request) throw new Error('approved leave fixture was not inserted');
      requestId = request.id;
      await tx
        .delete(attendanceRecalcQueue)
        .where(
          scoped(scope).where(
            attendanceRecalcQueue,
            and(
              eq(attendanceRecalcQueue.employeeId, world.employeeIds.e1),
              eq(attendanceRecalcQueue.workDate, leaveDay),
            ),
          ),
        );
      await enqueueAttendanceRecalc(
        tx,
        scope,
        [{ employeeId: world.employeeIds.e1, workDate: leaveDay }],
        'leave',
      );
    });
    await withTx(world.db, scope, actor, (tx) => service.drainBatch(tx, scope, fixedClock()));
    expect(
      (
        await withTx(world.db, scope, actor, (tx) =>
          reads.daysBetween(tx, scope, leaveDay, leaveDay, [world.employeeIds.e1]),
        )
      )[0],
    ).toMatchObject({ status: 'on_leave', leaveRequestId: requestId });

    await withTx(world.ownerDb, scope, systemActor('test'), async (tx) => {
      await tx
        .update(leaveRequests)
        .set({ status: 'cancelled' })
        .where(eq(leaveRequests.id, requestId));
      await enqueueAttendanceRecalc(
        tx,
        scope,
        [{ employeeId: world.employeeIds.e1, workDate: leaveDay }],
        'leave',
      );
    });
    await withTx(world.db, scope, actor, (tx) => service.drainBatch(tx, scope, fixedClock()));
    expect(
      (
        await withTx(world.db, scope, actor, (tx) =>
          reads.daysBetween(tx, scope, leaveDay, leaveDay, [world.employeeIds.e1]),
        )
      )[0],
    ).toMatchObject({ status: 'absent', leaveRequestId: null });
    const [row] = await withTx(world.db, scope, actor, (tx) =>
      tx
        .select({ sources: attendanceDays.sources })
        .from(attendanceDays)
        .where(
          scoped(scope).where(
            attendanceDays,
            and(
              eq(attendanceDays.employeeId, world.employeeIds.e1),
              eq(attendanceDays.workDate, leaveDay),
            ),
          ),
        ),
    );
    expect(row?.sources).toEqual([]);
  });

  it('W8 the first run queues the full lookback for current employees and then settles', async () => {
    await withTx(world.ownerDb, world.scopeA1, systemActor('test'), async (tx) => {
      await tx.delete(attendanceDays).where(scoped(world.scopeA1).where(attendanceDays));
      await tx
        .delete(attendanceRecalcQueue)
        .where(scoped(world.scopeA1).where(attendanceRecalcQueue));
    });
    const scope = world.scopeA1;
    const actor = world.caller(world.userA1).current().actor;
    const queued = await withTx(world.db, scope, actor, (tx) =>
      service.ensureRecentDays(tx, scope, fixedClock()),
    );
    expect(queued).toBe(126);
    const queueRows = await world.queueRows(scope);
    expect(queueRows).toHaveLength(126);
    expect(queueRows.some((row) => row.workDate === '2026-10-08')).toBe(true);
    expect(queueRows.some((row) => row.workDate === '2026-12-09')).toBe(true);
    await withTx(world.db, scope, actor, (tx) => service.drainBatch(tx, scope, fixedClock()));
    await expect(
      withTx(world.db, scope, actor, (tx) => service.ensureRecentDays(tx, scope, fixedClock())),
    ).resolves.toBe(0);
  });

  it('W9 locked days stay untouched while later queued days are calculated', async () => {
    const scope = world.scopeA1;
    const actor = world.caller(world.userA1).current().actor;
    const lockCalendar = new WorkCalendarService(world.db, world.caller(world.userA1));
    lockCalendar.registerGenderLookup({ genderOf: () => Promise.resolve(null) });
    const lockedService = new AttendanceDaysService(
      world.db,
      world.caller(world.userA1),
      new ShiftsService(world.db, world.caller(world.userA1), fixedClock),
      lockCalendar,
      new LeaveRequestsReadService(world.db),
      new AttendanceDayInputsService(),
      fixedClock,
    );
    lockedService.registerLockCheck({ lockedDays: () => Promise.resolve(new Set([day])) });
    await withTx(world.ownerDb, scope, systemActor('test'), async (tx) => {
      await tx
        .delete(attendanceDays)
        .where(
          scoped(scope).where(
            attendanceDays,
            and(
              eq(attendanceDays.employeeId, world.employeeIds.e1),
              gte(attendanceDays.workDate, day),
              lte(attendanceDays.workDate, '2026-12-08'),
            ),
          ),
        );
      await tx
        .delete(attendanceRecalcQueue)
        .where(
          scoped(scope).where(
            attendanceRecalcQueue,
            and(
              eq(attendanceRecalcQueue.employeeId, world.employeeIds.e1),
              gte(attendanceRecalcQueue.workDate, day),
              lte(attendanceRecalcQueue.workDate, '2026-12-08'),
            ),
          ),
        );
      await tx.insert(attendanceRecalcQueue).values([
        {
          tenantId: scope.tenantId,
          organizationId: scope.organizationId,
          employeeId: world.employeeIds.e1,
          workDate: day,
          reason: 'manual',
        },
        {
          tenantId: scope.tenantId,
          organizationId: scope.organizationId,
          employeeId: world.employeeIds.e1,
          workDate: '2026-12-08',
          reason: 'manual',
        },
      ]);
    });
    await expect(
      withTx(world.db, scope, actor, (tx) => lockedService.drainBatch(tx, scope, fixedClock())),
    ).resolves.toBe(2);
    const rows = await withTx(world.db, scope, actor, (tx) =>
      reads.daysBetween(tx, scope, day, '2026-12-08', [world.employeeIds.e1]),
    );
    expect(rows.map((row) => row.workDate)).toEqual(['2026-12-08']);
    expect(() =>
      lockedService.registerLockCheck({ lockedDays: () => Promise.resolve(new Set()) }),
    ).toThrow('already registered');
  });

  it('W10 does not compute before joining and removes rows after exit', async () => {
    const scope = world.scopeA1;
    const actor = world.caller(world.userA1).current().actor;
    await withTx(world.ownerDb, scope, systemActor('test'), async (tx) => {
      await tx
        .update(employees)
        .set({ joinDate: '2026-12-08' })
        .where(eq(employees.id, world.employeeIds.e2));
      await tx
        .update(employees)
        .set({ status: 'exited', exitDate: day, exitReason: 'resigned' })
        .where(eq(employees.id, world.employeeIds.e1));
      await tx
        .delete(attendanceDays)
        .where(
          scoped(scope).where(
            attendanceDays,
            and(
              eq(attendanceDays.employeeId, world.employeeIds.e1),
              eq(attendanceDays.workDate, '2026-12-08'),
            ),
          ),
        );
      await tx.insert(attendanceDays).values({
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
        employeeId: world.employeeIds.e1,
        workDate: '2026-12-08',
        dayKind: 'workday',
        status: 'absent',
      });
      await tx
        .delete(attendanceRecalcQueue)
        .where(
          scoped(scope).where(
            attendanceRecalcQueue,
            and(
              inArray(attendanceRecalcQueue.employeeId, [
                world.employeeIds.e1,
                world.employeeIds.e2,
              ]),
              gte(attendanceRecalcQueue.workDate, day),
              lte(attendanceRecalcQueue.workDate, '2026-12-08'),
            ),
          ),
        );
      await tx.insert(attendanceRecalcQueue).values([
        {
          tenantId: scope.tenantId,
          organizationId: scope.organizationId,
          employeeId: world.employeeIds.e2,
          workDate: day,
          reason: 'manual',
        },
        {
          tenantId: scope.tenantId,
          organizationId: scope.organizationId,
          employeeId: world.employeeIds.e1,
          workDate: '2026-12-08',
          reason: 'manual',
        },
      ]);
    });
    await withTx(world.db, scope, actor, (tx) => service.drainBatch(tx, scope, fixedClock()));
    const rows = await withTx(world.db, scope, actor, (tx) =>
      reads.daysBetween(tx, scope, day, '2026-12-08'),
    );
    expect(
      rows.some((row) => row.employeeId === world.employeeIds.e2 && row.workDate === day),
    ).toBe(false);
    expect(
      rows.some((row) => row.employeeId === world.employeeIds.e1 && row.workDate === '2026-12-08'),
    ).toBe(false);
  });
});
