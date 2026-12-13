// Integration test of the dated device-user mapping on a real Postgres (P7 unit H17, tests M1 to M4): the mapping
// with its employee and device name, the overlap refusal, the recalculation it queues and the unmapped list. Real:
// migrations, the app role with RLS, the services. Faked: the caller (no HTTP request); the punches are seeded as
// bos_owner with a committed batch, because the import service is another worker's file. Run:
// pnpm --filter @bos/api exec vitest run src/modules/attendance/device-users.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import { AttendanceDeviceUserDtoSchema, UnmappedDeviceUserDtoSchema } from '@bos/contracts';
import { attendanceImportBatches, rawAttendanceLogs } from '@bos/db';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import type { Db } from '../../platform/db/db.module';
import { systemActor, withTx, type TxScope } from '../../platform/db/tx';
import { AttendanceDevicesService } from './devices.service';
import { AttendanceDeviceUsersService } from './device-users.service';
import { attendanceWorld, type AttendanceWorld } from './test/harness';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let world: AttendanceWorld;
let devicesA1: AttendanceDevicesService;
let mappingsA1: AttendanceDeviceUsersService;
let e1 = '';
let e2 = '';
let e4 = '';
let frontDoorId = '';
let firstMappingId = '';

/** `status:code` of a refused call, or 'ok'. */
async function refusal(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
    return 'ok';
  } catch (error) {
    const e = error as { getStatus?: () => number; getResponse?: () => { code?: string } };
    return `${e.getStatus?.()}:${e.getResponse?.().code}`;
  }
}

/** A committed import batch and its raw punches, written as bos_owner (the import service is not this slice). */
async function seedCommittedPunches(
  ownerDb: Db,
  scope: TxScope,
  options: {
    deviceId: string;
    deviceUserId: string;
    punches: Date[];
    importedBy: string;
  },
): Promise<void> {
  await withTx(ownerDb, scope, systemActor('test'), async (tx) => {
    const [batch] = await tx
      .insert(attendanceImportBatches)
      .values({
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
        deviceId: options.deviceId,
        format: 'zk_attlog',
        status: 'committed',
        committedAt: new Date('2026-12-07T06:00:00Z'),
        importedBy: options.importedBy,
      })
      .returning({ id: attendanceImportBatches.id });
    if (batch === undefined) throw new Error('no import batch was written');

    await tx.insert(rawAttendanceLogs).values(
      options.punches.map((punchedAt) => ({
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
        deviceId: options.deviceId,
        deviceUserId: options.deviceUserId,
        punchedAt,
        batchId: batch.id,
        payloadHash: randomUUID(),
      })),
    );
  });
}

beforeAll(async () => {
  world = await attendanceWorld(drizzle);
  devicesA1 = new AttendanceDevicesService(world.db, world.caller(world.userA1));
  mappingsA1 = new AttendanceDeviceUsersService(
    world.db,
    world.caller(world.userA1),
    world.employees,
  );
  e1 = world.employeeIds.e1;
  e2 = world.employeeIds.e2;
  e4 = world.employeeIds.e4;
});

afterAll(async () => {
  await world?.close();
});

describe('attendance device users', () => {
  it('M1 a dated mapping is saved with the employee and the device name', async () => {
    const device = await devicesA1.create({
      name: 'Front door',
      serialNo: 'SN-D1',
      transport: 'file_import',
    });
    frontDoorId = device.id;

    const withDevice = await mappingsA1.create({
      deviceId: device.id,
      deviceUserId: '101',
      employeeId: e1,
      effectiveFrom: '2026-12-01',
    });
    expect(AttendanceDeviceUserDtoSchema.parse(withDevice)).toEqual(withDevice);
    expect(withDevice).toMatchObject({
      deviceId: device.id,
      deviceName: 'Front door',
      employee: { id: e1 },
      effectiveFrom: '2026-12-01',
      effectiveTo: null,
    });
    firstMappingId = withDevice.id;

    const allDevices = await mappingsA1.create({
      deviceUserId: '101',
      employeeId: e2,
      effectiveFrom: '2026-12-01',
    });
    expect(allDevices.deviceId).toBeNull();
    expect(allDevices.deviceName).toBeNull();

    const listed = await mappingsA1.list({ employeeId: e1 });
    expect(listed).toEqual([withDevice]);
  });

  it('M2 an overlap answers 409 assignment_overlap', async () => {
    const overlapping = () =>
      mappingsA1.create({
        deviceId: frontDoorId,
        deviceUserId: '101',
        employeeId: e2,
        effectiveFrom: '2026-12-20',
      });

    expect(await refusal(overlapping)).toBe('409:assignment_overlap');

    const shortened = await mappingsA1.update(firstMappingId, {
      expectedVersion: 1,
      mapping: { effectiveTo: '2026-12-19' },
    });
    expect(shortened).toMatchObject({ effectiveTo: '2026-12-19', version: 2 });

    const later = await overlapping();
    expect(later).toMatchObject({ effectiveFrom: '2026-12-20', effectiveTo: null });

    expect(
      await refusal(() =>
        mappingsA1.create({
          deviceId: frontDoorId,
          deviceUserId: '101',
          employeeId: e4,
          effectiveFrom: '2026-12-21',
        }),
      ),
    ).toBe('404:not_found');
  });

  it('M3 mapping queues the punch days of that device user for recalculation', async () => {
    const device = await devicesA1.create({
      name: 'Loading dock',
      serialNo: 'SN-D2',
      transport: 'file_import',
    });
    await seedCommittedPunches(world.ownerDb, world.scopeA1, {
      deviceId: device.id,
      deviceUserId: '201',
      importedBy: world.userA1,
      punches: [new Date('2026-12-03T09:00:00+05:45'), new Date('2026-12-04T09:00:00+05:45')],
    });

    const mapping = await mappingsA1.create({
      deviceId: device.id,
      deviceUserId: '201',
      employeeId: e1,
      effectiveFrom: '2026-12-04',
    });
    expect(await world.queueRows(world.scopeA1)).toEqual([
      { employeeId: e1, workDate: '2026-12-04', reason: 'mapping' },
    ]);

    await mappingsA1.update(mapping.id, {
      expectedVersion: 1,
      mapping: { effectiveFrom: '2026-12-01', employeeId: e2 },
    });
    const queued = await world.queueRows(world.scopeA1);
    expect(queued).toHaveLength(3);
    expect(queued).toEqual(
      expect.arrayContaining([
        { employeeId: e1, workDate: '2026-12-04', reason: 'mapping' },
        { employeeId: e2, workDate: '2026-12-03', reason: 'mapping' },
        { employeeId: e2, workDate: '2026-12-04', reason: 'mapping' },
      ]),
    );

    const fallbackDevice = await devicesA1.create({
      name: 'Historical fallback reader',
      serialNo: 'SN-D2-FALLBACK',
      transport: 'file_import',
    });
    const historicalCount = 5_001;
    const historicalDates = Array.from({ length: historicalCount }, (_, index) =>
      new Date(Date.UTC(1998, 0, 1 + index)).toISOString().slice(0, 10),
    );
    await seedCommittedPunches(world.ownerDb, world.scopeA1, {
      deviceId: fallbackDevice.id,
      deviceUserId: '202',
      importedBy: world.userA1,
      punches: [
        ...historicalDates.map((date) => new Date(`${date}T03:15:00.000Z`)),
        new Date('2026-11-01T03:15:00.000Z'),
      ],
    });
    const fallback = await mappingsA1.create({
      deviceUserId: '202',
      employeeId: e1,
      effectiveFrom: historicalDates[0]!,
    });
    const afterFallback = await world.queueRows(world.scopeA1);
    expect(
      afterFallback.filter(
        (row) =>
          row.employeeId === e1 &&
          row.workDate >= historicalDates[0]! &&
          row.workDate <= historicalDates[historicalCount - 1]!,
      ),
    ).toHaveLength(historicalCount);

    const override = await mappingsA1.create({
      deviceId: fallbackDevice.id,
      deviceUserId: '202',
      employeeId: e2,
      effectiveFrom: '2026-11-01',
      effectiveTo: '2026-11-02',
    });
    await seedCommittedPunches(world.ownerDb, world.scopeA1, {
      deviceId: fallbackDevice.id,
      deviceUserId: '202',
      importedBy: world.userA1,
      punches: [new Date('2026-11-02T03:15:00.000Z')],
    });
    expect(
      (await world.queueRows(world.scopeA1)).filter((row) => row.workDate === '2026-11-02'),
    ).toHaveLength(0);
    await mappingsA1.update(override.id, {
      expectedVersion: 1,
      mapping: { effectiveTo: '2026-11-01' },
    });
    const displacement = await world.queueRows(world.scopeA1);
    expect(displacement).toEqual(
      expect.arrayContaining([
        { employeeId: e1, workDate: '2026-11-01', reason: 'mapping' },
        { employeeId: e2, workDate: '2026-11-01', reason: 'mapping' },
        { employeeId: e1, workDate: '2026-11-02', reason: 'mapping' },
        { employeeId: e2, workDate: '2026-11-02', reason: 'mapping' },
      ]),
    );
    expect(fallback.employeeId).toBe(e1);
  });

  it('M4 unmapped lists device users with their punch counts until mapped', async () => {
    const device = await devicesA1.create({
      name: 'Warehouse',
      serialNo: 'SN-D3',
      transport: 'file_import',
    });
    await seedCommittedPunches(world.ownerDb, world.scopeA1, {
      deviceId: device.id,
      deviceUserId: '301',
      importedBy: world.userA1,
      punches: [new Date('2026-12-03T09:00:00+05:45'), new Date('2026-12-04T09:00:00+05:45')],
    });

    const before = await mappingsA1.unmapped();
    expect(before).toHaveLength(1);
    expect(UnmappedDeviceUserDtoSchema.parse(before[0])).toEqual(before[0]);
    expect(before[0]).toMatchObject({
      deviceUserId: '301',
      deviceName: 'Warehouse',
      punches: 2,
      firstPunchAt: '2026-12-03T03:15:00.000Z',
      lastPunchAt: '2026-12-04T03:15:00.000Z',
    });

    await mappingsA1.create({
      deviceId: device.id,
      deviceUserId: '301',
      employeeId: e1,
      effectiveFrom: '2026-12-04',
    });

    const after = await mappingsA1.unmapped();
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({
      deviceUserId: '301',
      punches: 1,
      firstPunchAt: '2026-12-03T03:15:00.000Z',
      lastPunchAt: '2026-12-03T03:15:00.000Z',
    });
  });
});
