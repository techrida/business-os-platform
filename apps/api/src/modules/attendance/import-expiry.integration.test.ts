// Integration test of the attendance import preview expiry (P7 unit H17, test J1): a preview nobody commits expires
// after 7 days, clears its rows and is audited; a young preview and a committed batch stay. Real: migrations, the app
// role with RLS, the services that write the batches. Faked: the caller (no HTTP request) and the fixed clock.
// Run: pnpm --filter @bos/api exec vitest run src/modules/attendance/import-expiry.integration.test.ts
import 'reflect-metadata';

import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Logger } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { TenantRunner } from '../../platform/db/tenant-run';
import { systemActor, withTx, type TxScope } from '../../platform/db/tx';
import { AttendanceDevicesService } from './devices.service';
import { AttendanceImportExpiryProcessor } from './import-expiry.sweeper';
import { AttendanceImportsService } from './imports.service';
import { attendanceWorld, fileOf, type AttendanceWorld } from './test/harness';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const DAY_MS = 24 * 60 * 60_000;

let world: AttendanceWorld;
let importsA1: AttendanceImportsService;
let importsA2: AttendanceImportsService;
let processor: AttendanceImportExpiryProcessor;
let runner: TenantRunner;

beforeAll(async () => {
  world = await attendanceWorld(drizzle);
  importsA1 = new AttendanceImportsService(
    world.db,
    world.caller(world.userA1),
    world.audit,
    world.clock,
  );
  importsA2 = new AttendanceImportsService(
    world.db,
    world.caller(world.userA2),
    world.audit,
    world.clock,
  );
  // The worker reads the tenant work list with the system handle (SYSTEM_DB in production); the owner handle is the
  // test's equivalent, because the app role's RLS hides other tenants' organizations.
  runner = new TenantRunner(world.db, world.ownerDb);
  processor = new AttendanceImportExpiryProcessor(runner, world.audit);
});

afterAll(async () => {
  await world?.close();
});

/** A device of one entity, so a preview can be created for it. */
async function deviceFor(userId: string, serialNo: string): Promise<string> {
  const devices = new AttendanceDevicesService(world.db, world.caller(userId));
  const device = await devices.create({
    name: `Device ${serialNo}`,
    serialNo,
    transport: 'file_import',
  });
  return device.id;
}

/** A previewed batch with one readable punch. */
async function previewFor(
  imports: AttendanceImportsService,
  deviceId: string,
  userId: string,
): Promise<string> {
  const preview = await imports.preview(
    { deviceId, format: 'zk_attlog', filename: `${userId}.dat` },
    fileOf([`${userId}\t2026-12-01 09:00:00\t1\t0`]),
  );
  return preview.id;
}

/** Moves a batch's creation time, as the owner: the sweep's only input is the stored time. The audit trigger needs
 * the actor that withTx sets, so the write goes through it rather than a bare owner query. */
async function ageBatch(scope: TxScope, id: string, at: Date): Promise<void> {
  await withTx(world.ownerDb, scope, systemActor('test'), async (tx) => {
    await tx.execute(
      sql`UPDATE app.attendance_import_batches SET created_at = ${at}::timestamptz WHERE id = ${id}::uuid`,
    );
  });
}

type BatchRow = {
  status: string;
  rows: unknown;
  version: number;
};

async function batchRow(id: string): Promise<BatchRow> {
  const { rows } = await world.ownerPool.query<BatchRow>(
    'SELECT status, rows, version FROM app.attendance_import_batches WHERE id = $1',
    [id],
  );
  const row = rows[0];
  if (row === undefined) throw new Error(`batch ${id} is missing`);
  return row;
}

async function expiredEvents(batchId: string): Promise<number> {
  const { rows } = await world.ownerPool.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM audit.audit_events
      WHERE tenant_id = $1 AND entity_id = $2 AND action = 'attendance.import.expired'`,
    [world.scopeA1.tenantId, batchId],
  );
  return rows[0]?.n ?? 0;
}

describe('the attendance import preview expiry', () => {
  it('J1 a preview older than 7 days expires; younger and committed ones stay', async () => {
    const now = world.clock();
    const staleAt = new Date(now.getTime() - 8 * DAY_MS);
    const youngAt = new Date(now.getTime() - 6 * DAY_MS);

    const deviceA1 = await deviceFor(world.userA1, 'SN-J1-A1');
    const deviceA2 = await deviceFor(world.userA2, 'SN-J1-A2');

    const staleA1 = await previewFor(importsA1, deviceA1, '811');
    const staleA2 = await previewFor(importsA2, deviceA2, '812');
    const youngA1 = await previewFor(importsA1, deviceA1, '813');

    // A committed batch is the record of the import and is never expired, however old it is.
    const committedA1 = await previewFor(importsA1, deviceA1, '814');
    await importsA1.commit(committedA1, { expectedVersion: 1 }, 'j1-commit');
    await ageBatch(world.scopeA1, committedA1, staleAt);

    await ageBatch(world.scopeA1, staleA1, staleAt);
    await ageBatch(world.scopeA2, staleA2, staleAt);
    await ageBatch(world.scopeA1, youngA1, youngAt);
    expect(await batchRow(staleA1)).toMatchObject({ status: 'previewed', version: 1 });
    expect((await batchRow(staleA1)).rows).not.toBeNull();

    const first = await processor.sweep(now);
    expect(first).toEqual({ expired: 2, failed: 0 });

    for (const id of [staleA1, staleA2]) {
      expect(await batchRow(id)).toMatchObject({ status: 'expired', rows: null, version: 2 });
      expect(await expiredEvents(id)).toBe(1);
    }
    expect(await batchRow(youngA1)).toMatchObject({ status: 'previewed', version: 1 });
    expect((await batchRow(youngA1)).rows).not.toBeNull();
    expect(await batchRow(committedA1)).toMatchObject({ status: 'committed' });
    expect(await expiredEvents(committedA1)).toBe(0);

    const second = await processor.sweep(now);
    expect(second).toEqual({ expired: 0, failed: 0 });
    expect(await expiredEvents(staleA1)).toBe(1);
    expect(await expiredEvents(staleA2)).toBe(1);
  });

  it('J2 sanitizes entity enumeration before TenantRunner logs and keeps entity failures fatal to the job', async () => {
    const marker = new Error('SENSITIVE-FILE-CONTENT-MARKER');
    const logged = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const enumeration = vi.spyOn(runner, 'runInTenant').mockRejectedValueOnce(marker);
    await expect(processor.sweep(world.clock())).rejects.toThrow('1 of 1 tenant(s) failed');
    expect(enumeration).toHaveBeenCalledOnce();
    expect(logged.mock.calls.flat().join(' ')).not.toContain(marker.message);
    enumeration.mockRestore();

    const runInTenant = runner.runInTenant.bind(runner);
    const entityFailure = vi
      .spyOn(runner, 'runInTenant')
      .mockImplementationOnce((scope, actor, fn, options) => runInTenant(scope, actor, fn, options))
      .mockRejectedValueOnce(marker);
    await expect(
      processor.process({ name: 'people.attendance.import-expiry' } as never),
    ).rejects.toThrow('one or more entities failed');
    expect(entityFailure).toHaveBeenCalled();
    expect(logged.mock.calls.flat().join(' ')).not.toContain(marker.message);
    entityFailure.mockRestore();
    logged.mockRestore();
  });
});
