// The attendance device, file-import and error-queue routes over the wire (P7 unit H17, tests X1 and X2): the real
// AppModule, route grants, raw upload reader and services on Postgres. A device is registered, a ZKTeco file with one
// good and one bad line is previewed, committed, its error queue read and the unmapped device user listed; then the
// refusals: a salesperson without the attendance grants, a JSON file body and a commit with no Idempotency-Key.
// Seeds its own tenant, as step-up.e2e.test.ts does, so the rows touch no other suite.
// Run with: pnpm --filter @bos/api test:e2e test/e2e/p7-attendance-imports.e2e.test.ts
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  AttendanceDeviceDtoSchema,
  AttendanceImportBatchDetailDtoSchema,
  AttendanceImportBatchDtoSchema,
  AttendanceImportErrorDtoSchema,
  ErrorBodySchema,
  UnmappedDeviceUserDtoSchema,
} from '@bos/contracts';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import { startFakeClamd, type FakeClamd } from '../../src/platform/documents/fake-clamd';
import { startApp, type TestApp } from './support/app';
import {
  createIsolatedStaffOrg,
  seedApprovalsWorld,
  type ApprovalsWorld,
  type PersonaKey,
} from './support/fixtures';

const e2e = inject('e2e');

let t: TestApp;
let clamd: FakeClamd;
let world: ApprovalsWorld;
let staff: { zitadelOrgId: string };
let filesRoot: string;

beforeAll(async () => {
  clamd = await startFakeClamd();
  filesRoot = await mkdtemp(join(tmpdir(), 'bos-e2e-attendance-imports-'));
  const isolated = await createIsolatedStaffOrg(e2e);
  staff = isolated.staff;
  world = await seedApprovalsWorld({ ...e2e, ...isolated }, 'e2e-attendance-imports');
  // AppModule reads these when it is imported; nothing here sends mail or scans a file.
  Object.assign(process.env, {
    CLAMD_HOST: clamd.host,
    CLAMD_PORT: String(clamd.port),
    SMTP_URL: e2e.mailpitSmtpUrl,
    MAIL_FROM: 'Business OS e2e <noreply@e2e-attendance-imports.test>',
    FILES_ROOT: filesRoot,
    DOCS_LINK_SECRET: 'an-integration-test-secret-of-32-plus-chars',
    WORKSPACE_PUBLIC_URL: 'http://app.e2e.test',
  });
  t = await startApp();
});

afterAll(async () => {
  await t?.close();
  await clamd?.close();
  await world?.close();
  if (filesRoot) await rm(filesRoot, { recursive: true, force: true });
});

async function auth(key: PersonaKey): Promise<string> {
  const persona = world.personas[key];
  return `Bearer ${await t.token(staff, { userId: persona.sub, roles: persona.tokenRoles })}`;
}

const show = (res: { status: number; body: unknown }): string =>
  `${res.status} ${JSON.stringify(res.body)}`;

/** A ZKTeco log body a real file would have: one readable punch, one unreadable line. */
function deviceFile(deviceUserId: string): Buffer {
  return Buffer.from(`${deviceUserId}\t2026-12-01 09:00:00\t1\t0\nthis line cannot be read`);
}

describe('attendance import routes', () => {
  const s = { deviceId: '', deviceUserId: '' };

  it('X1 create a device, preview a raw file, commit it, list errors', async () => {
    const founder = await auth('founder');
    s.deviceUserId = `9${randomUUID().slice(0, 8)}`;

    const created = await t
      .http()
      .post('/v1/attendance/devices')
      .set('authorization', founder)
      .send({
        name: `E2E device ${randomUUID().slice(0, 6)}`,
        serialNo: `E2E-${randomUUID()}`,
        transport: 'file_import',
      });
    expect(created.status, show(created)).toBe(201);
    const device = AttendanceDeviceDtoSchema.parse(created.body);
    s.deviceId = device.id;

    const previewed = await t
      .http()
      .post(`/v1/attendance/imports/preview?deviceId=${device.id}&format=zk_attlog&filename=a.dat`)
      .set('authorization', founder)
      .set('content-type', 'application/octet-stream')
      .send(deviceFile(s.deviceUserId));
    expect(previewed.status, show(previewed)).toBe(201);
    const preview = AttendanceImportBatchDetailDtoSchema.parse(previewed.body);
    expect(preview).toMatchObject({ status: 'previewed', rowsNew: 1, rowsInvalid: 1 });

    const committed = await t
      .http()
      .post(`/v1/attendance/imports/${preview.id}/commit`)
      .set('authorization', founder)
      .set('idempotency-key', randomUUID())
      .send({ expectedVersion: preview.version });
    expect(committed.status, show(committed)).toBe(200);
    const batch = AttendanceImportBatchDtoSchema.parse(committed.body);
    expect(batch).toMatchObject({ status: 'committed', rowsNew: 1, rowsInvalid: 1 });
    expect(batch.committedAt).not.toBeNull();

    const errors = await t
      .http()
      .get(`/v1/attendance/imports/${preview.id}/errors`)
      .set('authorization', founder);
    expect(errors.status, show(errors)).toBe(200);
    const errorRows = (errors.body as unknown[]).map((row) =>
      AttendanceImportErrorDtoSchema.parse(row),
    );
    expect(errorRows).toHaveLength(1);
    expect(errorRows[0]).toMatchObject({
      batchId: preview.id,
      lineNo: 2,
      errorCode: 'bad_format',
    });

    const unmapped = await t
      .http()
      .get('/v1/attendance/device-users/unmapped')
      .set('authorization', founder);
    expect(unmapped.status, show(unmapped)).toBe(200);
    const unmappedRows = (unmapped.body as unknown[]).map((row) =>
      UnmappedDeviceUserDtoSchema.parse(row),
    );
    expect(unmappedRows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          deviceUserId: s.deviceUserId,
          deviceId: device.id,
          punches: 1,
        }),
      ]),
    );
  });

  it('X2 permissions, media type and missing key', async () => {
    const founder = await auth('founder');
    const sales = await auth('sales');

    const salesImports = await t
      .http()
      .get('/v1/attendance/imports')
      .set('authorization', sales);
    expect(salesImports.status, show(salesImports)).toBe(403);
    expect(ErrorBodySchema.parse(salesImports.body).error.code).toBe('forbidden');

    const salesDevice = await t
      .http()
      .post('/v1/attendance/devices')
      .set('authorization', sales)
      .send({
        name: 'Denied device',
        serialNo: `E2E-DENIED-${randomUUID()}`,
        transport: 'file_import',
      });
    expect(salesDevice.status, show(salesDevice)).toBe(403);

    const wrongType = await t
      .http()
      .post(`/v1/attendance/imports/preview?deviceId=${s.deviceId}&format=zk_attlog&filename=a.dat`)
      .set('authorization', founder)
      .set('content-type', 'application/json')
      .send({ hello: 'world' });
    expect(wrongType.status, show(wrongType)).toBe(415);
    expect(ErrorBodySchema.parse(wrongType.body).error.code).toBe('unsupported_media_type');

    const noKey = await t
      .http()
      .post(`/v1/attendance/imports/${randomUUID()}/commit`)
      .set('authorization', founder)
      .send({ expectedVersion: 1 });
    expect(noKey.status, show(noKey)).toBe(400);
  });
});
