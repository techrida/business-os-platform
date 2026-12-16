// H20 manual recalculation API service checks on a real Postgres database. Route authorization is exercised by the
// controller guard in the API suite; this file proves range, future-day and period-lock behavior.
import 'reflect-metadata';

import {
  attendanceCheckins,
  attendanceConsents,
  attendanceDays,
  attendanceRecalcQueue,
  employeeManagerAssignments,
  employees,
  scoped,
} from '@bos/db';
import { drizzle } from 'drizzle-orm/node-postgres';
import { and, eq, gte, lte } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { systemActor, withTx } from '../../../platform/db/tx';
import type { Principal } from '../../../platform/authz/principal';
import { AuditService } from '../../../platform/audit/audit.service';
import { LeaveRequestsReadService } from '../../leave/requests/leave-requests-read.service';
import { WorkCalendarService } from '../../work-calendar/work-calendar.service';
import {
  AttendanceDayInputsService,
  devicePunchSource,
  webCheckinSource,
} from './attendance-day-inputs';
import { AttendanceDaysService } from './attendance-days.service';
import { AttendanceDaysReadService } from './attendance-days-read.service';
import './attendance-days.reach';
import { EmployeesService } from '../../employees/employees.service';
import { ReportingLineService } from '../../employees/structure/reporting-line.service';
import { StructureReadService } from '../../employees/structure/structure-read.service';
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
  calendar.registerGenderLookup({ genderOf: () => Promise.resolve(null) });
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
      await tx
        .delete(attendanceRecalcQueue)
        .where(
          scoped(world.scopeA1).where(
            attendanceRecalcQueue,
            and(
              gte(attendanceRecalcQueue.workDate, callerDate.from),
              lte(attendanceRecalcQueue.workDate, callerDate.to),
            ),
          ),
        );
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
    await expect(
      service.queueRange({ from: '2026-10-01', to: '2026-12-07' }),
    ).rejects.toMatchObject({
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
    locked.registerLockCheck({ lockedDays: () => Promise.resolve(new Set(['2026-12-07'])) });
    await expect(locked.queueRange({ from: '2026-12-07', to: '2026-12-07' })).rejects.toMatchObject(
      {
        status: 409,
        response: { code: 'period_locked' },
      },
    );
  });

  it('A1/A2 list reach is own, direct-report or all; detail hides ungranted location data', async () => {
    const scope = world.scopeA1;
    const employeeId = world.employeeIds.e1;
    let checkinId = '';
    await withTx(world.ownerDb, scope, systemActor('test'), async (tx) => {
      await tx
        .delete(attendanceDays)
        .where(
          scoped(scope).where(
            attendanceDays,
            and(
              eq(attendanceDays.employeeId, employeeId),
              eq(attendanceDays.workDate, '2026-12-07'),
            ),
          ),
        );
      await tx
        .delete(attendanceCheckins)
        .where(
          scoped(scope).where(attendanceCheckins, eq(attendanceCheckins.employeeId, employeeId)),
        );
      await tx
        .delete(attendanceConsents)
        .where(
          scoped(scope).where(attendanceConsents, eq(attendanceConsents.employeeId, employeeId)),
        );
      await tx.update(employees).set({ userId: world.userA1 }).where(eq(employees.id, employeeId));
      const [consent] = await tx
        .insert(attendanceConsents)
        .values({
          tenantId: scope.tenantId,
          organizationId: scope.organizationId,
          employeeId,
          consentVersion: 1,
          textSha256: 'a'.repeat(64),
        })
        .returning({ id: attendanceConsents.id });
      if (!consent) throw new Error('attendance consent fixture was not inserted');
      const [checkin] = await tx
        .insert(attendanceCheckins)
        .values({
          tenantId: scope.tenantId,
          organizationId: scope.organizationId,
          employeeId,
          direction: 'in',
          serverTime: new Date('2026-12-07T03:15:00.000Z'),
          workDate: '2026-12-07',
          latitude: '27.717200',
          longitude: '85.324000',
          accuracyM: '10.00',
          locationStatus: 'captured',
          photoStatus: 'not_collected',
          workMode: 'office',
          consentId: consent.id,
        })
        .returning({ id: attendanceCheckins.id });
      if (!checkin) throw new Error('attendance check-in fixture was not inserted');
      checkinId = checkin.id;
      await tx.insert(attendanceDays).values({
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
        employeeId,
        workDate: '2026-12-07',
        dayKind: 'workday',
        status: 'present',
        sources: [
          {
            kind: 'web_checkin',
            id: checkinId,
            at: '2026-12-07T03:15:00.000Z',
            direction: 'in',
            label: 'Web check-in',
          },
        ],
      });
    });

    const principalOf = (grants: Principal['grants']) => {
      const base = world.caller(world.userA1).current();
      return { ...base, principal: { ...base.principal, grants } };
    };
    const noLocation = new AttendanceDaysReadService(
      world.db,
      { current: () => principalOf(new Map([['attendance.read', 'own']])) },
      null as never,
      null as never,
      service,
      fixedClock,
    );
    const hidden = await noLocation.detail(employeeId, { date: '2026-12-07' });
    expect(hidden.checkins[0]).not.toHaveProperty('latitude');
    expect(hidden.checkins[0]).not.toHaveProperty('longitude');
    expect(hidden).not.toHaveProperty('rawPunches');

    const withLocation = new AttendanceDaysReadService(
      world.db,
      {
        current: () =>
          principalOf(
            new Map([
              ['attendance.read', 'own'],
              ['attendance.location.read', 'own'],
            ]),
          ),
      },
      null as never,
      null as never,
      service,
      fixedClock,
    );
    const visible = await withLocation.detail(employeeId, { date: '2026-12-07' });
    expect(visible.checkins[0]).toMatchObject({ latitude: 27.7172, longitude: 85.324 });
    await expect(withLocation.detail(employeeId, { date: '07-12-2026' })).rejects.toMatchObject({
      status: 400,
    });

    await withTx(world.ownerDb, scope, systemActor('test'), async (tx) => {
      await tx
        .update(employees)
        .set({ userId: world.userA2 })
        .where(eq(employees.id, world.employeeIds.e2));
      await tx.insert(employeeManagerAssignments).values({
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
        employeeId,
        managerEmployeeId: world.employeeIds.e2,
        kind: 'functional',
        effectiveFrom: '2026-01-01',
        createdBy: world.userA1,
      });
      await tx.insert(attendanceDays).values({
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
        employeeId: world.employeeIds.e2,
        workDate: '2026-12-07',
        dayKind: 'workday',
        status: 'absent',
      });
    });
    const reporting = new ReportingLineService();
    const makeCaller = (userId: string, grants: Principal['grants']) => ({
      current: () => {
        const base = world.caller(userId).current();
        return {
          ...base,
          scope,
          actor: { ...base.actor, id: userId },
          principal: { ...base.principal, ...scope, grants },
        };
      },
    });
    const ownCaller = makeCaller(world.userA1, new Map([['attendance.read', 'own']]));
    const managerCaller = makeCaller(world.userA2, new Map([['attendance.read', 'own']]));
    const allCaller = makeCaller(world.userA1, new Map([['attendance.read', 'all']]));
    const ownRead = new AttendanceDaysReadService(
      world.db,
      ownCaller,
      world.employees,
      reporting,
      service,
      fixedClock,
    );
    const managerEmployees = new EmployeesService(
      world.db,
      managerCaller,
      new AuditService(world.db),
      new StructureReadService(world.db, managerCaller, reporting),
    );
    const managerRead = new AttendanceDaysReadService(
      world.db,
      managerCaller,
      managerEmployees,
      reporting,
      service,
      fixedClock,
    );
    const allRead = new AttendanceDaysReadService(
      world.db,
      allCaller,
      world.employees,
      reporting,
      service,
      fixedClock,
    );
    expect(
      (
        await ownRead.list({
          from: '2026-12-07',
          to: '2026-12-07',
          view: 'mine',
          limit: 100,
          offset: 0,
        })
      ).items.map((row) => row.employeeId),
    ).toEqual([employeeId]);
    expect(
      (
        await managerRead.list({
          from: '2026-12-07',
          to: '2026-12-07',
          view: 'team',
          limit: 100,
          offset: 0,
        })
      ).items.map((row) => row.employeeId),
    ).toEqual([employeeId]);
    await expect(
      allRead.list({ from: '2026-12-07', to: '2026-12-07', view: 'all', limit: 100, offset: 0 }),
    ).resolves.toMatchObject({ total: 2 });
  });
});
