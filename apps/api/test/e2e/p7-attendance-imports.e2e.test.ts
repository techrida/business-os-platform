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
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import { systemActor, withTx } from '../../src/platform/db/tx';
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
let staff: Awaited<ReturnType<typeof createIsolatedStaffOrg>>['staff'];
let tenantId = '';
let filesRoot: string;

beforeAll(async () => {
  clamd = await startFakeClamd();
  filesRoot = await mkdtemp(join(tmpdir(), 'bos-e2e-attendance-imports-'));
  const isolated = await createIsolatedStaffOrg(e2e);
  tenantId = isolated.tenantId;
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

    const salesImports = await t.http().get('/v1/attendance/imports').set('authorization', sales);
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

    // Exercise current grants over HTTP using the same signed token: deleting the founder raw-read row and
    // bumping the tenant authz version must invalidate the role cache before service-level dual-grant checks.
    const previewPath = `/v1/attendance/imports/preview?deviceId=${s.deviceId}&format=zk_attlog&filename=split-grant.dat`;
    const replayPreviewResponse = await t
      .http()
      .post(previewPath)
      .set('authorization', founder)
      .set('content-type', 'application/octet-stream')
      .send(deviceFile(`8${randomUUID().slice(0, 8)}`));
    expect(replayPreviewResponse.status, show(replayPreviewResponse)).toBe(201);
    const replayPreview = AttendanceImportBatchDetailDtoSchema.parse(replayPreviewResponse.body);
    const replayKey = randomUUID();
    const replayCommit = await t
      .http()
      .post(`/v1/attendance/imports/${replayPreview.id}/commit`)
      .set('authorization', founder)
      .set('idempotency-key', replayKey)
      .send({ expectedVersion: replayPreview.version });
    expect(replayCommit.status, show(replayCommit)).toBe(200);

    const pendingResponse = await t
      .http()
      .post(previewPath)
      .set('authorization', founder)
      .set('content-type', 'application/octet-stream')
      .send(deviceFile(`7${randomUUID().slice(0, 8)}`));
    expect(pendingResponse.status, show(pendingResponse)).toBe(201);
    const pending = AttendanceImportBatchDetailDtoSchema.parse(pendingResponse.body);

    const errorPreviewResponse = await t
      .http()
      .post(previewPath)
      .set('authorization', founder)
      .set('content-type', 'application/octet-stream')
      .send(Buffer.from(`6${randomUUID().slice(0, 8)}\t2026-12-01 09:00:00\t1\t0\ninvalid line`));
    expect(errorPreviewResponse.status, show(errorPreviewResponse)).toBe(201);
    const errorPreview = AttendanceImportBatchDetailDtoSchema.parse(errorPreviewResponse.body);
    const errorCommit = await t
      .http()
      .post(`/v1/attendance/imports/${errorPreview.id}/commit`)
      .set('authorization', founder)
      .set('idempotency-key', randomUUID())
      .send({ expectedVersion: errorPreview.version });
    expect(errorCommit.status, show(errorCommit)).toBe(200);
    const errorList = await t
      .http()
      .get(`/v1/attendance/imports/${errorPreview.id}/errors`)
      .set('authorization', founder);
    expect(errorList.status, show(errorList)).toBe(200);
    const importErrorId = AttendanceImportErrorDtoSchema.parse((errorList.body as unknown[])[0]).id;

    const { rows: grantRows } = await world.pool.query<{
      id: string;
      scope: string;
      seeded: boolean;
    }>(
      `SELECT id, scope, seeded FROM app.role_permissions
       WHERE tenant_id = $1 AND role_key = 'founder' AND permission = 'attendance.raw.read'`,
      [tenantId],
    );
    const rawGrant = grantRows[0];
    if (rawGrant === undefined)
      throw new Error('the isolated founder has no raw-read grant to revoke');
    const scope = { tenantId, organizationId: staff.organizationId };
    const roleDb = drizzle({ client: world.pool });
    await withTx(roleDb, scope, systemActor('e2e-attendance-role-permissions'), async (tx) => {
      await tx.execute(
        sql`DELETE FROM app.role_permissions WHERE id = ${rawGrant.id} AND tenant_id = ${tenantId}`,
      );
      await tx.execute(
        sql`UPDATE app.authz_versions SET version = version + 1 WHERE tenant_id = ${tenantId}`,
      );
    });
    try {
      const noReadList = await t.http().get('/v1/attendance/imports').set('authorization', founder);
      expect(noReadList.status, show(noReadList)).toBe(403);

      const splitPreview = await t
        .http()
        .post(previewPath)
        .set('authorization', founder)
        .set('content-type', 'application/octet-stream')
        .send(deviceFile(`5${randomUUID().slice(0, 8)}`));
      expect(splitPreview.status, show(splitPreview)).toBe(403);
      expect(ErrorBodySchema.parse(splitPreview.body).error.message).toBe('Forbidden');

      const deniedDiscard = await t
        .http()
        .post(`/v1/attendance/imports/${pending.id}/discard`)
        .set('authorization', founder)
        .send({ expectedVersion: pending.version });
      expect(deniedDiscard.status, show(deniedDiscard)).toBe(403);

      const deniedCommit = await t
        .http()
        .post(`/v1/attendance/imports/${pending.id}/commit`)
        .set('authorization', founder)
        .set('idempotency-key', randomUUID())
        .send({ expectedVersion: pending.version });
      expect(deniedCommit.status, show(deniedCommit)).toBe(403);

      const deniedReplay = await t
        .http()
        .post(`/v1/attendance/imports/${replayPreview.id}/commit`)
        .set('authorization', founder)
        .set('idempotency-key', replayKey)
        .send({ expectedVersion: replayPreview.version });
      expect(deniedReplay.status, show(deniedReplay)).toBe(403);

      for (const outcome of ['resolve', 'ignore'] as const) {
        const denied = await t
          .http()
          .post(`/v1/attendance/import-errors/${importErrorId}/${outcome}`)
          .set('authorization', founder)
          .send({ expectedVersion: 1, note: `Denied ${outcome}` });
        expect(denied.status, show(denied)).toBe(403);
      }
    } finally {
      await withTx(roleDb, scope, systemActor('e2e-attendance-role-permissions'), async (tx) => {
        await tx.execute(sql`
            INSERT INTO app.role_permissions (id, tenant_id, role_key, permission, scope, seeded)
            VALUES (${rawGrant.id}, ${tenantId}, 'founder', 'attendance.raw.read', ${rawGrant.scope}, ${rawGrant.seeded})
          `);
        await tx.execute(
          sql`UPDATE app.authz_versions SET version = version + 1 WHERE tenant_id = ${tenantId}`,
        );
      });
    }
    const restored = await t.http().get('/v1/attendance/imports').set('authorization', founder);
    expect(restored.status, show(restored)).toBe(200);
  });
});
