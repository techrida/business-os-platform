// Integration test of attendance devices on a real Postgres (P7 unit H17, tests W1 to W3): register, list and edit a
// device; a serial number is unique per tenant across entities; another entity sees nothing. Real: migrations, the
// app role with RLS, the service. Faked: the caller (no HTTP request). Run:
// pnpm --filter @bos/api exec vitest run src/modules/attendance/devices.integration.test.ts
import 'reflect-metadata';

import { AttendanceDeviceDtoSchema } from '@bos/contracts';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { AttendanceDevicesService } from './devices.service';
import { AttendanceImportsService } from './imports.service';
import { attendanceWorld, type AttendanceWorld } from './test/harness';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let world: AttendanceWorld;
let devicesA1: AttendanceDevicesService;
let devicesA2: AttendanceDevicesService;
let frontDoorId = '';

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

beforeAll(async () => {
  world = await attendanceWorld(drizzle);
  devicesA1 = new AttendanceDevicesService(world.db, world.caller(world.userA1));
  devicesA2 = new AttendanceDevicesService(world.db, world.caller(world.userA2));
});

afterAll(async () => {
  await world?.close();
});

describe('attendance devices', () => {
  it('W1 a device is created, listed and edited', async () => {
    const created = await devicesA1.create({
      name: 'Front door',
      serialNo: 'SN-1',
      transport: 'file_import',
    });
    expect(AttendanceDeviceDtoSchema.parse(created)).toEqual(created);
    expect(created).toMatchObject({
      name: 'Front door',
      serialNo: 'SN-1',
      status: 'active',
      createdBy: world.userA1,
      version: 1,
    });
    frontDoorId = created.id;

    const listed = await devicesA1.list();
    expect(listed.map((device) => device.id)).toContain(created.id);

    const edited = await devicesA1.update(created.id, {
      expectedVersion: 1,
      device: { location: 'Lobby' },
    });
    expect(edited).toMatchObject({ version: 2, location: 'Lobby', serialNo: 'SN-1' });

    await expect(
      devicesA1.update(created.id, { expectedVersion: 1, device: { location: 'Hall' } }),
    ).rejects.toThrow('This record was changed by someone else; reload it and try again');
  });

  it('W2 a serial is taken once per tenant, even across entities', async () => {
    expect(
      await refusal(() =>
        devicesA1.create({ name: 'Second door', serialNo: 'SN-1', transport: 'file_import' }),
      ),
    ).toBe('409:device_serial_taken');

    expect(
      await refusal(() =>
        devicesA2.create({ name: 'Other entity', serialNo: 'SN-1', transport: 'file_import' }),
      ),
    ).toBe('409:device_serial_taken');

    const backDoor = await devicesA1.create({
      name: 'Back door',
      serialNo: 'SN-2',
      transport: 'file_import',
    });
    expect(
      await refusal(() =>
        devicesA1.update(backDoor.id, { expectedVersion: 1, device: { serialNo: 'SN-1' } }),
      ),
    ).toBe('409:device_serial_taken');
  });

  it('W4 serial identity stays frozen after a preview or retained punch, while unused devices can change it', async () => {
    const imports = new AttendanceImportsService(
      world.db,
      world.caller(world.userA1),
      world.audit,
      world.clock,
    );
    const unused = await devicesA1.create({
      name: 'Unused reader',
      serialNo: 'SN-W4-UNUSED',
      transport: 'file_import',
    });
    expect(
      (
        await devicesA1.update(unused.id, {
          expectedVersion: 1,
          device: { serialNo: 'SN-W4-CHANGED' },
        })
      ).serialNo,
    ).toBe('SN-W4-CHANGED');

    const previewDevice = await devicesA1.create({
      name: 'Preview reader',
      serialNo: 'SN-W4-PREVIEW',
      transport: 'file_import',
    });
    const preview = await imports.preview(
      { deviceId: previewDevice.id, format: 'zk_attlog', filename: 'preview.dat' },
      Buffer.from('901\t2026-12-01 09:00:00\t1\t0'),
    );
    expect(
      await refusal(() =>
        devicesA1.update(previewDevice.id, {
          expectedVersion: 1,
          device: { serialNo: 'SN-W4-OTHER' },
        }),
      ),
    ).toBe('409:conflict');
    await imports.discard(preview.id, { expectedVersion: 1 });
    expect(
      (
        await devicesA1.update(previewDevice.id, {
          expectedVersion: 1,
          device: { serialNo: 'SN-W4-DISCARDED-OK' },
        })
      ).serialNo,
    ).toBe('SN-W4-DISCARDED-OK');

    const usedDevice = await devicesA1.create({
      name: 'Used reader',
      serialNo: 'SN-W4-USED',
      transport: 'file_import',
    });
    const usedPreview = await imports.preview(
      { deviceId: usedDevice.id, format: 'zk_attlog', filename: 'used.dat' },
      Buffer.from('902\t2026-12-01 09:05:00\t1\t0'),
    );
    await imports.commit(usedPreview.id, { expectedVersion: 1 }, 'w4-commit');
    expect(
      await refusal(() =>
        devicesA1.update(usedDevice.id, {
          expectedVersion: 1,
          device: { serialNo: 'SN-W4-RELEASED' },
        }),
      ),
    ).toBe('409:conflict');
    expect(
      await refusal(() =>
        devicesA1.create({
          name: 'Duplicate serial steal',
          serialNo: 'SN-W4-USED',
          transport: 'file_import',
        }),
      ),
    ).toBe('409:device_serial_taken');
    expect(
      (
        await devicesA1.update(usedDevice.id, {
          expectedVersion: 1,
          device: { name: 'Still the same device', serialNo: 'SN-W4-USED' },
        })
      ).name,
    ).toBe('Still the same device');
  });

  it('W3 another entity sees no device', async () => {
    expect(await devicesA2.list()).toEqual([]);
    expect(
      await refusal(() =>
        devicesA2.update(frontDoorId, { expectedVersion: 2, device: { name: 'Renamed' } }),
      ),
    ).toBe('404:not_found');
  });
});
