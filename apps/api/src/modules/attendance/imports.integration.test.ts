// Integration test of attendance file imports on a real Postgres (P7 unit H17, tests I1 to I9): preview counts,
// commit into the append-only raw log, idempotent replay, recalculation queueing, discard, a retired device and the
// error queue. Real: migrations, the app role with RLS, the services. Faked: the caller (no HTTP request) and the
// fixed clock. Run: pnpm --filter @bos/api exec vitest run src/modules/attendance/imports.integration.test.ts
import 'reflect-metadata';

import {
  type AttendanceImportBatchDetailDto,
  type AttendanceImportBatchDto,
  AttendanceImportBatchDetailDtoSchema,
  AttendanceImportBatchDtoSchema,
  AttendanceImportErrorDtoSchema,
} from '@bos/contracts';
import type { AccessScope, Permission } from '@bos/contracts';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import type { TxScope } from '../../platform/db/tx';
import { AttendanceDeviceUsersService } from './device-users.service';
import { AttendanceDevicesService } from './devices.service';
import { rowsDigest, punchPayloadHash } from './imports.rules';
import { AttendanceImportsService } from './imports.service';
import { attendanceWorld, fileOf, type AttendanceWorld } from './test/harness';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let world: AttendanceWorld;
let importsA1: AttendanceImportsService;
let importsA2: AttendanceImportsService;
let devicesA1: AttendanceDevicesService;
let mappingsA1: AttendanceDeviceUsersService;
let batchI1 = '';
let committedI2: AttendanceImportBatchDto | null = null;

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

/** The API error a call throws, for its exact message. */
async function failureOf(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
    return null;
  } catch (error) {
    return error;
  }
}

function previewOf(
  service: AttendanceImportsService,
  deviceId: string,
  lines: string[],
): Promise<AttendanceImportBatchDetailDto> {
  return service.preview({ deviceId, format: 'zk_attlog', filename: 'a.dat' }, fileOf(lines));
}

async function countRaw(scope: TxScope, batchId?: string): Promise<number> {
  const { rows } = await world.ownerPool.query<{ n: number }>(
    batchId === undefined
      ? `SELECT count(*)::int AS n FROM app.raw_attendance_logs
          WHERE tenant_id = $1 AND organization_id = $2`
      : `SELECT count(*)::int AS n FROM app.raw_attendance_logs
          WHERE tenant_id = $1 AND organization_id = $2 AND batch_id = $3`,
    batchId === undefined
      ? [scope.tenantId, scope.organizationId]
      : [scope.tenantId, scope.organizationId, batchId],
  );
  return rows[0]?.n ?? 0;
}

async function storedHashes(scope: TxScope, batchId: string): Promise<string[]> {
  const { rows } = await world.ownerPool.query<{ payload_hash: string }>(
    `SELECT payload_hash FROM app.raw_attendance_logs
      WHERE tenant_id = $1 AND organization_id = $2 AND batch_id = $3`,
    [scope.tenantId, scope.organizationId, batchId],
  );
  return rows.map((row) => row.payload_hash);
}

async function batchState(
  scope: TxScope,
  id: string,
): Promise<{
  status: string;
  rows: unknown;
  rows_new: number;
  rows_duplicate: number;
  rows_digest: string | null;
  committed_at: Date | null;
  version: number;
}> {
  const { rows } = await world.ownerPool.query<{
    status: string;
    rows: unknown;
    rows_new: number;
    rows_duplicate: number;
    rows_digest: string | null;
    committed_at: Date | null;
    version: number;
  }>(
    `SELECT status, rows, rows_new, rows_duplicate, rows_digest, committed_at, version
       FROM app.attendance_import_batches
      WHERE tenant_id = $1 AND organization_id = $2 AND id = $3`,
    [scope.tenantId, scope.organizationId, id],
  );
  const row = rows[0];
  if (row === undefined) throw new Error('no batch row');
  return row;
}

async function errorRows(
  scope: TxScope,
  batchId: string,
): Promise<{ line_no: number; error_code: string; status: string; raw_line: string }[]> {
  const { rows } = await world.ownerPool.query<{
    line_no: number;
    error_code: string;
    status: string;
    raw_line: string;
  }>(
    `SELECT line_no, error_code, status, raw_line FROM app.attendance_import_errors
      WHERE tenant_id = $1 AND organization_id = $2 AND batch_id = $3
      ORDER BY line_no`,
    [scope.tenantId, scope.organizationId, batchId],
  );
  return rows;
}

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
  devicesA1 = new AttendanceDevicesService(world.db, world.caller(world.userA1));
  mappingsA1 = new AttendanceDeviceUsersService(
    world.db,
    world.caller(world.userA1),
    world.employees,
  );
});

afterAll(async () => {
  await world?.close();
});

describe('attendance file imports', () => {
  it('I1 preview stores nothing in the raw log and counts new, duplicate and invalid', async () => {
    const device = await devicesA1.create({
      name: 'Import front door',
      serialNo: 'SN-I1',
      transport: 'file_import',
    });
    const preview = await previewOf(importsA1, device.id, [
      '11\t2026-12-04 09:00:00\t1\t0',
      '12\t2026-12-04 09:05:00\t1\t0',
      '13\t2026-12-04 09:10:00\t1\t0',
      '11\t2026-12-04 09:00:00\t1\t0',
      'garbage',
    ]);
    batchI1 = preview.id;

    expect(AttendanceImportBatchDetailDtoSchema.parse(preview)).toEqual(preview);
    expect(preview).toMatchObject({
      status: 'previewed',
      rowsTotal: 5,
      rowsNew: 3,
      rowsDuplicate: 1,
      rowsInvalid: 1,
      openErrors: 0,
    });
    expect(preview.previewRows).toHaveLength(4);
    for (const row of preview.previewRows) {
      expect(row.payloadHash).toBe(
        punchPayloadHash(device.serialNo, {
          deviceUserId: row.deviceUserId,
          punchedAt: new Date(row.punchedAt),
          punchType: row.punchType,
          verifyMode: row.verifyMode,
        }),
      );
    }
    expect(preview.previewErrors).toEqual([
      { lineNo: 5, rawLine: 'garbage', errorCode: 'bad_format' },
    ]);
    expect(await countRaw(world.scopeA1)).toBe(0);
  });

  it('I2 commit appends the new punches, queues the errors and writes the digest', async () => {
    const committed = await importsA1.commit(batchI1, { expectedVersion: 1 }, 'k1');
    committedI2 = committed;

    expect(AttendanceImportBatchDtoSchema.parse(committed)).toEqual(committed);
    expect(committed.status).toBe('committed');
    expect(committed.committedAt).not.toBeNull();
    expect(await countRaw(world.scopeA1, batchI1)).toBe(3);

    const errors = await errorRows(world.scopeA1, batchI1);
    expect(errors).toEqual([
      { line_no: 5, error_code: 'bad_format', status: 'open', raw_line: 'garbage' },
    ]);

    const stored = await storedHashes(world.scopeA1, batchI1);
    expect(committed.rowsDigest).toBe(rowsDigest(stored));

    const batch = await batchState(world.scopeA1, batchI1);
    expect(batch.rows).toBeNull();

    const { rows: events } = await world.ownerPool.query<{ meta: Record<string, number> }>(
      `SELECT meta FROM audit.audit_events
        WHERE tenant_id = $1 AND organization_id = $2 AND entity_id = $3
          AND action = 'attendance.import.committed'`,
      [world.scopeA1.tenantId, world.scopeA1.organizationId, batchI1],
    );
    expect(events).toHaveLength(1);
    expect(events[0]?.meta).toMatchObject({ rowsNew: 3, rowsDuplicate: 1, rowsInvalid: 1 });

    const { rows: devices } = await world.ownerPool.query<{ last_import_at: Date | null }>(
      `SELECT last_import_at FROM app.attendance_devices
        WHERE tenant_id = $1 AND organization_id = $2 AND id = $3`,
      [world.scopeA1.tenantId, world.scopeA1.organizationId, committed.deviceId],
    );
    expect(devices[0]?.last_import_at).not.toBeNull();
  });

  it('I3 the same file twice adds zero rows', async () => {
    const devices = await devicesA1.list();
    const first = devices.find((row) => row.serialNo === 'SN-I1');
    if (first === undefined) throw new Error('SN-I1 is missing');

    const again = await previewOf(importsA1, first.id, [
      '11\t2026-12-04 09:00:00\t1\t0',
      '12\t2026-12-04 09:05:00\t1\t0',
      '13\t2026-12-04 09:10:00\t1\t0',
      '11\t2026-12-04 09:00:00\t1\t0',
      'garbage',
    ]);
    expect(again).toMatchObject({ rowsNew: 0, rowsDuplicate: 4, rowsInvalid: 1 });

    const committed = await importsA1.commit(again.id, { expectedVersion: 1 }, 'k-i3');
    expect(committed.rowsNew).toBe(0);
    expect(committed.rowsDigest).toBeNull();
    expect(await countRaw(world.scopeA1)).toBe(3);
  });

  it('I4 two previews of one file committed one after the other add the rows once', async () => {
    const device = await devicesA1.create({
      name: 'Import warehouse',
      serialNo: 'SN-I4',
      transport: 'file_import',
    });
    const lines = [
      '201\t2026-12-05 09:00:00\t1\t0',
      '202\t2026-12-05 09:05:00\t1\t0',
      '203\t2026-12-05 09:10:00\t1\t0',
      '201\t2026-12-05 09:00:00\t1\t0',
      'garbage',
    ];
    const p = await previewOf(importsA1, device.id, lines);
    const q = await previewOf(importsA1, device.id, lines);
    expect(q.rowsNew).toBe(3);

    const before = await countRaw(world.scopeA1);
    await importsA1.commit(p.id, { expectedVersion: 1 }, 'k-i4-p');
    const committedQ = await importsA1.commit(q.id, { expectedVersion: 1 }, 'k-i4-q');

    expect(committedQ).toMatchObject({ rowsNew: 0, rowsDuplicate: 4 });
    expect(await countRaw(world.scopeA1)).toBe(before + 3);
  });

  it('I5 a replayed commit answers the first result; a second key is refused', async () => {
    const replayed = await importsA1.commit(batchI1, { expectedVersion: 1 }, 'k1');
    expect(replayed).toEqual(committedI2);
    expect(await refusal(() => importsA1.commit(batchI1, { expectedVersion: 2 }, 'k2'))).toBe(
      '409:import_not_previewed',
    );
  });

  it('I6 commit queues recalculation for mapped employees on their Kathmandu days', async () => {
    const device = await devicesA1.create({
      name: 'Import loading dock',
      serialNo: 'SN-I6',
      transport: 'file_import',
    });
    await mappingsA1.create({
      deviceId: device.id,
      deviceUserId: '101',
      employeeId: world.employeeIds.e1,
      effectiveFrom: '2026-12-01',
    });
    await mappingsA1.create({
      deviceUserId: '102',
      employeeId: world.employeeIds.e2,
      effectiveFrom: '2026-12-01',
    });

    const preview = await previewOf(importsA1, device.id, [
      '101\t2026-12-04 23:50:00\t1\t0',
      '102\t2026-12-04 08:00:00\t1\t0',
      '103\t2026-12-04 09:00:00\t1\t0',
    ]);
    await importsA1.commit(preview.id, { expectedVersion: 1 }, 'k-i6');

    const queued = await world.queueRows(world.scopeA1);
    expect(queued).toHaveLength(2);
    expect(queued).toEqual(
      expect.arrayContaining([
        { employeeId: world.employeeIds.e1, workDate: '2026-12-04', reason: 'import' },
        { employeeId: world.employeeIds.e2, workDate: '2026-12-04', reason: 'import' },
      ]),
    );
  });

  it('I7 discard clears the preview; commit after discard is refused', async () => {
    const device = await devicesA1.create({
      name: 'Import back door',
      serialNo: 'SN-I7',
      transport: 'file_import',
    });
    const preview = await previewOf(importsA1, device.id, ['301\t2026-12-06 09:00:00\t1\t0']);
    const discarded = await importsA1.discard(preview.id, { expectedVersion: 1 });

    expect(discarded.status).toBe('discarded');
    expect((await batchState(world.scopeA1, preview.id)).rows).toBeNull();
    expect(await refusal(() => importsA1.commit(preview.id, { expectedVersion: 2 }, 'k3'))).toBe(
      '409:import_not_previewed',
    );
  });

  it('I8 retired device, unreadable file and other entity', async () => {
    const retired = await devicesA1.create({
      name: 'Retired reader',
      serialNo: 'SN-I8R',
      transport: 'file_import',
    });
    await devicesA1.update(retired.id, { expectedVersion: 1, device: { status: 'retired' } });
    expect(
      await refusal(() => previewOf(importsA1, retired.id, ['401\t2026-12-06 09:00:00\t1\t0'])),
    ).toBe('409:device_retired');

    const active = await devicesA1.create({
      name: 'Active reader',
      serialNo: 'SN-I8',
      transport: 'file_import',
    });
    const failure = await failureOf(() => previewOf(importsA1, active.id, ['']));
    const response = (
      failure as { getResponse?: () => { code?: string; message?: string } }
    ).getResponse?.();
    expect(response).toMatchObject({
      code: 'import_file_unreadable',
      message: 'The file is empty.',
    });

    expect(await refusal(() => importsA2.get(batchI1))).toBe('404:not_found');
  });

  it('I9 an error is resolved or ignored once', async () => {
    const [error] = await importsA1.listErrors(batchI1);
    if (error === undefined) throw new Error('the committed batch has no error row');

    const resolved = await importsA1.handleError(
      error.id,
      { expectedVersion: 1, note: 'Fixed in file 2' },
      'resolved',
    );
    expect(AttendanceImportErrorDtoSchema.parse(resolved)).toEqual(resolved);
    expect(resolved).toMatchObject({
      status: 'resolved',
      resolvedBy: world.userA1,
      resolutionNote: 'Fixed in file 2',
    });

    expect(
      await refusal(() =>
        importsA1.handleError(error.id, { expectedVersion: 2, note: 'Again' }, 'resolved'),
      ),
    ).toBe('409:conflict');

    const after = await importsA1.listErrors(batchI1);
    expect(after).toHaveLength(1);
    expect(after[0]?.status).toBe('resolved');
  });

  it('I10 import writes require both grants before lookup, mutation, or idempotency replay', async () => {
    const base = world.caller(world.userA1).current();
    const grants = new Map<Permission, AccessScope>([['attendance.import', 'all']]);
    const importOnly = {
      current: () => ({
        ...base,
        principal: { ...base.principal, grants },
      }),
    };
    const importsWithoutRead = new AttendanceImportsService(
      world.db,
      importOnly,
      world.audit,
      world.clock,
    );
    const denied = await failureOf(() =>
      importsWithoutRead.preview(
        {
          deviceId: '00000000-0000-4000-8000-000000000001',
          format: 'zk_attlog',
          filename: 'denied.dat',
        },
        Buffer.from('101\t2026-12-01 09:00:00\t1\t0'),
      ),
    );
    expect((denied as { getStatus: () => number }).getStatus()).toBe(403);
    expect((denied as { getResponse: () => { reason: string } }).getResponse().reason).toBe(
      'no_permission',
    );

    const device = await devicesA1.create({
      name: 'Permission reader',
      serialNo: 'SN-I10',
      transport: 'file_import',
    });
    const preview = await previewOf(importsA1, device.id, [
      '101\t2026-12-01 09:00:00\t1\t0',
      'bad line',
    ]);
    expect(
      await refusal(() => importsWithoutRead.discard(preview.id, { expectedVersion: 1 })),
    ).toBe('403:forbidden');
    expect(
      await refusal(() =>
        importsWithoutRead.commit(preview.id, { expectedVersion: 1 }, 'i10-denied'),
      ),
    ).toBe('403:forbidden');

    const replayDevice = await devicesA1.create({
      name: 'Replay reader',
      serialNo: 'SN-I10-REPLAY',
      transport: 'file_import',
    });
    const replayPreview = await previewOf(importsA1, replayDevice.id, [
      '102\t2026-12-01 09:05:00\t1\t0',
    ]);
    await importsA1.commit(replayPreview.id, { expectedVersion: 1 }, 'i10-replay');
    expect(
      await refusal(() =>
        importsWithoutRead.commit(replayPreview.id, { expectedVersion: 1 }, 'i10-replay'),
      ),
    ).toBe('403:forbidden');

    const readGrants = new Map<Permission, AccessScope>([['attendance.raw.read', 'all']]);
    const readOnly = {
      current: () => ({
        ...base,
        principal: { ...base.principal, grants: readGrants },
      }),
    };
    const importsWithoutImport = new AttendanceImportsService(
      world.db,
      readOnly,
      world.audit,
      world.clock,
    );
    expect(
      await refusal(() =>
        importsWithoutImport.preview(
          {
            deviceId: device.id,
            format: 'zk_attlog',
            filename: 'denied.dat',
          },
          Buffer.from('101\t2026-12-01 09:00:00\t1\t0'),
        ),
      ),
    ).toBe('403:forbidden');
    expect(
      await refusal(() => importsWithoutImport.discard(preview.id, { expectedVersion: 1 })),
    ).toBe('403:forbidden');
    expect(
      await refusal(() =>
        importsWithoutImport.commit(preview.id, { expectedVersion: 1 }, 'i10-read-only'),
      ),
    ).toBe('403:forbidden');

    const committed = await importsA1.commit(preview.id, { expectedVersion: 1 }, 'i10-known-error');
    const errors = await importsA1.listErrors(committed.id);
    expect(errors).toHaveLength(1);
    expect(
      await refusal(() =>
        importsWithoutImport.handleError(
          errors[0]!.id,
          { expectedVersion: 1, note: 'resolved' },
          'resolved',
        ),
      ),
    ).toBe('403:forbidden');
    expect(
      await refusal(() =>
        importsWithoutRead.handleError(
          errors[0]!.id,
          { expectedVersion: 1, note: 'resolved' },
          'resolved',
        ),
      ),
    ).toBe('403:forbidden');
    expect(
      await refusal(() =>
        importsWithoutRead.handleError(
          errors[0]!.id,
          { expectedVersion: 1, note: 'ignored' },
          'ignored',
        ),
      ),
    ).toBe('403:forbidden');
    const resolved = await importsA1.handleError(
      errors[0]!.id,
      { expectedVersion: 1, note: 'authorized resolve' },
      'resolved',
    );
    expect(resolved.status).toBe('resolved');
  });

  it('I11 NUL input creates no batch and Unicode excerpts remain safe through commit and error reads', async () => {
    const device = await devicesA1.create({
      name: 'Storage safety reader',
      serialNo: 'SN-I11',
      transport: 'file_import',
    });
    const before = await importsA1.list({ limit: 50, offset: 0 });
    const nul = await failureOf(() =>
      importsA1.preview(
        { deviceId: device.id, format: 'zk_attlog', filename: 'nul.dat' },
        Buffer.from('101\t2026-12-01 09:00:00\u0000\t1\t0'),
      ),
    );
    expect((nul as { getStatus: () => number }).getStatus()).toBe(422);
    expect((nul as { getResponse: () => { message: string } }).getResponse().message).toBe(
      'The file contains an unsupported NUL character.',
    );
    expect((await importsA1.list({ limit: 50, offset: 0 })).total).toBe(before.total);

    const longBadLine = `${'x'.repeat(499)}😀\tbad`;
    const preview = await importsA1.preview(
      { deviceId: device.id, format: 'zk_attlog', filename: 'unicode.dat' },
      Buffer.from(`101\t2026-12-01 09:00:00\t1\t0\n${longBadLine}`),
    );
    expect(preview.previewErrors[0]?.rawLine).toBe('x'.repeat(499));
    await importsA1.commit(preview.id, { expectedVersion: 1 }, 'i11-commit');
    const stored = await importsA1.listErrors(preview.id);
    expect(stored[0]?.rawLine).toBe('x'.repeat(499));
    expect(stored[0]?.rawLine.length).toBeLessThanOrEqual(500);
  });

  it('I12 commits more than 13107 distinct employee/day pairs using bounded queue inserts', async () => {
    const count = 13_108;
    const start = new Date('1990-01-01T00:00:00Z');
    const dates = Array.from({ length: count }, (_, index) => {
      const date = new Date(start.getTime() + index * 86_400_000).toISOString().slice(0, 10);
      return date;
    });
    const device = await devicesA1.create({
      name: 'Large history reader',
      serialNo: 'SN-I12',
      transport: 'file_import',
    });
    await mappingsA1.create({
      deviceId: device.id,
      deviceUserId: '1212',
      employeeId: world.employeeIds.e1,
      effectiveFrom: dates[0]!,
    });
    const preview = await importsA1.preview(
      { deviceId: device.id, format: 'zk_attlog', filename: 'history.dat' },
      fileOf(dates.map((date) => `1212\t${date} 09:00:00\t1\t0`)),
    );
    await importsA1.commit(preview.id, { expectedVersion: 1 }, 'i12-large-history');

    const queued = await world.queueRows(world.scopeA1);
    expect(
      queued.filter(
        (row) =>
          row.employeeId === world.employeeIds.e1 &&
          row.workDate >= dates[0]! &&
          row.workDate <= dates[count - 1]!,
      ),
    ).toHaveLength(count);
  });
});
