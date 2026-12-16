import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import {
  attendanceDays,
  attendanceDeviceUsers,
  attendanceDevices,
  attendanceImportBatches,
  attendancePeriods,
  createStaffUser,
  rawAttendanceLogs,
  scoped,
} from '@bos/db';
import { addDaysToDay, bsMonthOfDay, bsMonthRange } from '@bos/locale';
import { and, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { BadRequestException } from '@nestjs/common';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { systemActor, withTx } from '../../../platform/db/tx';
import { attendanceWorld, type AttendanceWorld } from '../test/harness';
import { AttendanceExceptionsService } from './attendance-exceptions.service';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const PERIOD = '2082-07';
const PERIOD_RANGE = bsMonthRange(2082, 7);
const DAY_1 = PERIOD_RANGE.start;
const DAY_2 = addDaysToDay(DAY_1, 1);
const DAY_3 = addDaysToDay(DAY_1, 2);
const NEXT_MONTH_DAY = addDaysToDay(PERIOD_RANGE.end, 1);
const LOCKED_AT = new Date(`${addDaysToDay(PERIOD_RANGE.end, 2)}T10:00:00.000Z`);

let world: AttendanceWorld;
let service: AttendanceExceptionsService;
let employeeE1Id: string;
let employeeE2Id: string;
let employeeA2Id: string;
let deviceId: string;
let batchId: string;

beforeAll(async () => {
  world = await attendanceWorld(drizzle);
  const principal = world.caller(world.userA1).current().principal;
  const userA1Second = (
    await createStaffUser(world.ownerPool, {
      ...world.scopeA1,
      idpOrgId: principal.idpOrgId,
    })
  ).userId;

  employeeE1Id = (
    await world.insertEmployee(world.scopeA1, {
      employeeNo: 'E-001',
      legalName: 'Employee One',
      userId: world.userA1,
    })
  ).id;
  employeeE2Id = (
    await world.insertEmployee(world.scopeA1, {
      employeeNo: 'E-002',
      legalName: 'Employee Two',
      userId: userA1Second,
    })
  ).id;
  employeeA2Id = (
    await world.insertEmployee(world.scopeA2, {
      employeeNo: 'E-003',
      legalName: 'Entity A2 Employee',
      userId: world.userA2,
    })
  ).id;

  await withTx(world.ownerDb, world.scopeA1, systemActor('test'), async (tx) => {
    const [device] = await tx
      .insert(attendanceDevices)
      .values({
        tenantId: world.scopeA1.tenantId,
        organizationId: world.scopeA1.organizationId,
        name: 'Front door',
        serialNo: `H21-${randomUUID()}`,
        createdBy: world.userA1,
      })
      .returning({ id: attendanceDevices.id });
    if (!device) throw new Error('no attendance device was written');
    deviceId = device.id;

    const [batch] = await tx
      .insert(attendanceImportBatches)
      .values({
        tenantId: world.scopeA1.tenantId,
        organizationId: world.scopeA1.organizationId,
        deviceId,
        format: 'csv',
        status: 'committed',
        importedBy: world.userA1,
        committedAt: new Date(`${PERIOD_RANGE.end}T10:00:00.000Z`),
      })
      .returning({ id: attendanceImportBatches.id });
    if (!batch) throw new Error('no attendance import batch was written');
    batchId = batch.id;

    await tx.insert(attendanceDeviceUsers).values({
      tenantId: world.scopeA1.tenantId,
      organizationId: world.scopeA1.organizationId,
      deviceId,
      deviceUserId: '7',
      employeeId: employeeE1Id,
      effectiveFrom: '2020-01-01',
      createdBy: world.userA1,
    });

    await tx.insert(attendanceDays).values([
      {
        tenantId: world.scopeA1.tenantId,
        organizationId: world.scopeA1.organizationId,
        employeeId: employeeE1Id,
        workDate: DAY_1,
        dayKind: 'workday',
        firstIn: new Date(`${DAY_1}T03:20:00.000Z`),
        status: 'incomplete',
        exceptionCodes: ['missing_checkout'],
      },
      {
        tenantId: world.scopeA1.tenantId,
        organizationId: world.scopeA1.organizationId,
        employeeId: employeeE1Id,
        workDate: DAY_2,
        dayKind: 'workday',
        status: 'present',
        lateMinutes: 25,
        exceptionCodes: ['late_beyond_grace'],
      },
      {
        tenantId: world.scopeA1.tenantId,
        organizationId: world.scopeA1.organizationId,
        employeeId: employeeE2Id,
        workDate: DAY_1,
        dayKind: 'workday',
        status: 'absent',
        exceptionCodes: ['absent_without_leave'],
      },
      {
        tenantId: world.scopeA1.tenantId,
        organizationId: world.scopeA1.organizationId,
        employeeId: employeeE2Id,
        workDate: DAY_2,
        dayKind: 'workday',
        status: 'present',
        exceptionCodes: ['photo_missing'],
      },
      {
        tenantId: world.scopeA1.tenantId,
        organizationId: world.scopeA1.organizationId,
        employeeId: employeeE1Id,
        workDate: DAY_3,
        dayKind: 'workday',
        status: 'present',
        exceptionCodes: ['no_shift'],
      },
      {
        tenantId: world.scopeA1.tenantId,
        organizationId: world.scopeA1.organizationId,
        employeeId: employeeE1Id,
        workDate: NEXT_MONTH_DAY,
        dayKind: 'workday',
        status: 'incomplete',
        exceptionCodes: ['missing_checkout'],
      },
    ]);

    await tx.insert(attendancePeriods).values({
      tenantId: world.scopeA1.tenantId,
      organizationId: world.scopeA1.organizationId,
      periodStart: PERIOD_RANGE.start,
      periodEnd: PERIOD_RANGE.end,
      bsYear: 2082,
      bsMonth: 7,
      status: 'open',
    });

    await tx.insert(rawAttendanceLogs).values([
      {
        tenantId: world.scopeA1.tenantId,
        organizationId: world.scopeA1.organizationId,
        deviceId,
        deviceUserId: '99',
        punchedAt: new Date(`${DAY_1}T03:00:00.000Z`),
        batchId,
        payloadHash: randomUUID(),
        receivedAt: new Date(`${DAY_1}T03:00:00.000Z`),
      },
      {
        tenantId: world.scopeA1.tenantId,
        organizationId: world.scopeA1.organizationId,
        deviceId,
        deviceUserId: '99',
        punchedAt: new Date(`${DAY_1}T12:00:00.000Z`),
        batchId,
        payloadHash: randomUUID(),
        receivedAt: new Date(`${DAY_1}T12:00:00.000Z`),
      },
      {
        tenantId: world.scopeA1.tenantId,
        organizationId: world.scopeA1.organizationId,
        deviceId,
        deviceUserId: '7',
        punchedAt: new Date(`${DAY_1}T03:10:00.000Z`),
        batchId,
        payloadHash: randomUUID(),
        receivedAt: new Date(`${PERIOD_RANGE.end}T10:00:00.000Z`),
      },
      {
        tenantId: world.scopeA1.tenantId,
        organizationId: world.scopeA1.organizationId,
        deviceId,
        deviceUserId: '7',
        punchedAt: new Date(`${DAY_2}T03:10:00.000Z`),
        batchId,
        payloadHash: randomUUID(),
        receivedAt: new Date(`${addDaysToDay(PERIOD_RANGE.end, 3)}T10:00:00.000Z`),
      },
      {
        tenantId: world.scopeA1.tenantId,
        organizationId: world.scopeA1.organizationId,
        deviceId,
        deviceUserId: '7',
        punchedAt: new Date(`${DAY_2}T12:10:00.000Z`),
        batchId,
        payloadHash: randomUUID(),
        receivedAt: new Date(`${addDaysToDay(PERIOD_RANGE.end, 3)}T10:00:00.000Z`),
      },
    ]);
  });

  await withTx(world.ownerDb, world.scopeA2, systemActor('test'), async (tx) => {
    await tx.insert(attendanceDays).values({
      tenantId: world.scopeA2.tenantId,
      organizationId: world.scopeA2.organizationId,
      employeeId: employeeA2Id,
      workDate: DAY_1,
      dayKind: 'workday',
      status: 'incomplete',
      exceptionCodes: ['missing_checkout'],
    });
  });
});

beforeEach(async () => {
  service = new AttendanceExceptionsService(world.db, world.caller(world.userA1));
  await withTx(world.ownerDb, world.scopeA1, systemActor('test'), async (tx) => {
    await tx
      .update(attendancePeriods)
      .set({ status: 'locked', lockedAt: LOCKED_AT, lockedBy: world.userA1 })
      .where(
        scoped(world.scopeA1).where(
          attendancePeriods,
          and(eq(attendancePeriods.bsYear, 2082), eq(attendancePeriods.bsMonth, 7)),
        ),
      );
  });
});

afterAll(async () => {
  await world?.close();
});

describe('attendance exceptions W1', () => {
  it('W1 the report lists the six kinds in order', async () => {
    const rows = await service.list({ period: PERIOD });

    expect(rows.map((row) => row.kind)).toEqual([
      'missing_checkout',
      'late_beyond_grace',
      'absent_without_leave',
      'unmapped_punches',
      'punch_after_lock',
      'photo_missing',
    ]);
    expect(rows).toHaveLength(6);
    expect(rows[0]).toMatchObject({
      employee: {
        id: employeeE1Id,
        employeeNo: 'E-001',
        displayName: 'Employee One',
        userId: world.userA1,
      },
      workDate: DAY_1,
      detail: 'Checked in at 09:05; no check-out.',
      link: `/attendance/days/${employeeE1Id}/${DAY_1}`,
    });
    expect(rows[1]).toMatchObject({
      employee: { id: employeeE1Id },
      workDate: DAY_2,
      detail: 'Late by 25 min.',
    });
    expect(rows[2]).toMatchObject({ employee: { id: employeeE2Id }, workDate: DAY_1 });
    expect(rows[3]).toMatchObject({
      employee: null,
      workDate: null,
      detail: 'Device user 99 on Front door: 2 punches with no employee.',
      link: '/settings/people/attendance',
    });
    expect(rows[4]).toMatchObject({
      employee: { id: employeeE1Id },
      workDate: DAY_2,
      detail: '2 punches arrived after the period was locked.',
    });
    expect(rows[5]).toMatchObject({ employee: { id: employeeE2Id }, workDate: DAY_2 });
  });
});

describe('attendance exceptions W2', () => {
  it('W2 filters kinds in the canonical report order', async () => {
    const rows = await service.list({
      period: PERIOD,
      kind: ['photo_missing', 'unmapped_punches'],
    });

    expect(rows.map((row) => row.kind)).toEqual(['unmapped_punches', 'photo_missing']);
  });
});

describe('attendance exceptions W3', () => {
  it('W3 excludes other codes and months and an open period has no after-lock rows', async () => {
    await withTx(world.ownerDb, world.scopeA1, systemActor('test'), async (tx) => {
      await tx
        .update(attendancePeriods)
        .set({ status: 'open', lockedAt: null, lockedBy: null })
        .where(
          scoped(world.scopeA1).where(
            attendancePeriods,
            and(eq(attendancePeriods.bsYear, 2082), eq(attendancePeriods.bsMonth, 7)),
          ),
        );
    });

    const monthRows = await service.list({ period: PERIOD });
    expect(monthRows).toHaveLength(5);
    expect(monthRows.map((row) => row.kind)).not.toContain('punch_after_lock');
    expect(monthRows.map((row) => row.workDate)).not.toContain(DAY_3);
    expect(monthRows.map((row) => row.workDate)).not.toContain(NEXT_MONTH_DAY);

    const nextMonth = bsMonthOfDay(NEXT_MONTH_DAY);
    const nextRows = await service.list({
      period: `${nextMonth.bsYear}-${String(nextMonth.bsMonth).padStart(2, '0')}`,
    });
    expect(nextRows).toHaveLength(1);
    expect(nextRows[0]).toMatchObject({ kind: 'missing_checkout', workDate: NEXT_MONTH_DAY });
  });
});

describe('attendance exceptions W4', () => {
  it('W4 another entity sees only its own attendance row', async () => {
    service = new AttendanceExceptionsService(world.db, world.caller(world.userA2));

    const rows = await service.list({ period: PERIOD });

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      kind: 'missing_checkout',
      employee: { id: employeeA2Id },
      workDate: DAY_1,
    });
  });
});

describe('attendance exceptions W5', () => {
  it('W5 a month outside the calendar is a bad request', async () => {
    const error = await service.list({ period: '2200-01' }).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(BadRequestException);
    expect((error as BadRequestException).getStatus()).toBe(400);
    expect((error as BadRequestException).getResponse()).toMatchObject({ code: 'bad_request' });
  });
});
