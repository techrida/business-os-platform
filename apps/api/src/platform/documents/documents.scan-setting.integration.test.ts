// The tenant's virus scanning switch (X-C11, setting documents.scan_enabled on Settings > Document templates) against a
// real Postgres 16 (Testcontainers, migrations as bos_owner, queries as bos_app) and the real DiskStorageAdapter on a
// temp dir. The scan queue is a recording fake, so "queued" means one docs.scan job was added.
// Needs Docker. Run: pnpm --filter @bos/api exec vitest run src/platform/documents/documents.scan-setting.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';

import { createTenantWithEntity, settings } from '@bos/db';
import type { Queue } from 'bullmq';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { DocumentsScanMode } from '../config/config';
import type { Db } from '../db/db.module';
import { systemActor, withTx, type Actor, type TxScope } from '../db/tx';
import { DocumentsService } from './documents.service';
import { SCAN_SKIPPED_RESULT, UNSCANNED_ENGINE } from './finish-unscanned';
import { SignedLinks, type LinkStore } from './signed-link';
import { DiskStorageAdapter } from './storage.adapter';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';

// requestTx() reads the HTTP request context, which does not exist here; upload() sets the scope it answers.
const current = vi.hoisted((): { scope: TxScope; actor: Actor } => ({
  scope: { tenantId: '', organizationId: '' },
  actor: { kind: 'user', id: '', correlationId: 'test-correlation' },
}));
vi.mock('../db/tx', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../db/tx')>();
  return { ...actual, requestTx: () => ({ scope: current.scope, actor: current.actor }) };
});

// Lets a test make the read of the switch fail, as a database timeout would. Everything else is real.
const settingRead = vi.hoisted(() => ({ fail: false }));
vi.mock('../settings/tenant-wide-settings', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../settings/tenant-wide-settings')>();
  return {
    ...actual,
    readSettingAt: ((...args: Parameters<typeof actual.readSettingAt>) =>
      settingRead.fail
        ? Promise.reject(new Error('settings read timed out'))
        : actual.readSettingAt(...args)) as typeof actual.readSettingAt,
  };
});

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const USER = randomUUID();
const PDF = () => Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n');

class MemoryStore implements LinkStore {
  claim(): Promise<boolean> {
    return Promise.resolve(true);
  }
}

let testDb: TestDatabase;
let pool: Pool;
let db: Db;
let storageRoot: string;
let storage: DiskStorageAdapter;
/** Scanning on (the default: no settings row). */
let scanOn: TxScope;
/** Scanning switched off on Settings > Document templates. */
let scanOff: TxScope;

const authz = { assert: vi.fn() };
const audit = { record: vi.fn().mockResolvedValue(undefined) };
const queue = { add: vi.fn().mockResolvedValue({}) };

/** The tenant's switch, stored as the settings screen stores it: a new version on the default company. */
async function switchScanning(scope: TxScope, enabled: boolean): Promise<void> {
  await withTx(db, scope, systemActor('test'), async (tx) => {
    await tx
      .insert(settings)
      .values({ ...scope, key: 'documents.scan_enabled', version: 1, value: enabled });
  });
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  // Not a test of isolation: the role without row-level security, as the other upload tests here (X-T06).
  pool = new Pool({ connectionString: testDb.appNoRlsUrl, max: 8 });
  db = drizzle({ client: pool });
  scanOn = await createTenantWithEntity(pool);
  scanOff = await createTenantWithEntity(pool);
  await switchScanning(scanOff, false);
  storageRoot = await mkdtemp(join(tmpdir(), 'bos-scan-setting-it-'));
  storage = new DiskStorageAdapter(storageRoot);
});

afterAll(async () => {
  await pool?.end();
  await testDb?.drop();
  if (storageRoot) await rm(storageRoot, { recursive: true, force: true });
});

beforeEach(() => {
  settingRead.fail = false;
  authz.assert.mockReset();
  audit.record.mockClear();
  queue.add.mockReset().mockResolvedValue({});
});

function serviceIn(mode: DocumentsScanMode): DocumentsService {
  const service = new DocumentsService(
    db,
    storage,
    new SignedLinks('a-scan-off-test-secret-of-32-plus-chars', new MemoryStore()),
    queue as unknown as Queue,
    authz,
    audit,
    mode,
  );
  service.registerOwner({
    ownerType: 'test_memo',
    resource: (scope) =>
      Promise.resolve({
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
        ownerUserId: USER,
      }),
  });
  return service;
}

/** Creates a document in `scope` and sends its bytes through the real receive path of `service`. */
async function upload(service: DocumentsService, scope: TxScope) {
  const actor: Actor = { kind: 'user', id: USER, correlationId: 'test-correlation' };
  const who = { scope, actor };
  current.scope = scope;
  current.actor = actor;
  const created = await withTx(db, scope, actor, (tx) =>
    service.create(tx, {
      ownerType: 'test_memo',
      ownerId: randomUUID(),
      filename: 'invoice.pdf',
      declaredMime: 'application/pdf',
      sizeBytes: PDF().length,
    }),
  );
  const dto = await service.receiveContent(
    created.versionId,
    Readable.from([PDF()]),
    PDF().length,
    { documentId: created.documentId, who },
  );
  return { ...created, dto };
}

async function row(versionId: string) {
  const { rows } = await pool.query<{ status: string; scan_engine: string | null }>(
    `SELECT status, scan_engine FROM app.document_versions WHERE id = $1`,
    [versionId],
  );
  const r = rows[0];
  if (r === undefined) throw new Error('no such version');
  return r;
}

const scanResults = (versionId: string) =>
  audit.record.mock.calls
    .map(
      ([, event]) => event as { action: string; entityId: string; meta?: Record<string, unknown> },
    )
    .filter((e) => e.action === 'document.scanned' && e.entityId === versionId)
    .map((e) => e.meta?.['result']);

describe('the tenant switch decides whether an upload is scanned', () => {
  it.each([
    ['clamav', true, 'queued'],
    ['clamav', false, 'finished unscanned'],
    ['off', true, 'finished unscanned'],
  ] as const)('scan mode %s, setting %s: upload is %s', async (mode, enabled, expected) => {
    const u = await upload(serviceIn(mode), enabled ? scanOn : scanOff);
    if (expected === 'queued') {
      expect(queue.add).toHaveBeenCalledTimes(1);
      expect((await row(u.versionId)).status).toBe('quarantined');
      return;
    }
    expect(queue.add).not.toHaveBeenCalled();
    expect(await row(u.versionId)).toEqual({ status: 'clean', scan_engine: UNSCANNED_ENGINE });
    expect(scanResults(u.versionId)).toEqual([SCAN_SKIPPED_RESULT]);
    expect(u.dto).toMatchObject({ status: 'clean', scannedAt: null });
  });

  it('the switch is per tenant', async () => {
    const service = serviceIn('clamav');
    const a = await upload(service, scanOff);
    expect(queue.add).not.toHaveBeenCalled();
    expect((await row(a.versionId)).status).toBe('clean');

    const b = await upload(service, scanOn);
    expect(queue.add).toHaveBeenCalledTimes(1);
    expect((await row(b.versionId)).status).toBe('quarantined');
  });

  // Review of PR 262: the bytes are already stored when the switch is read. A failed read must not fail the upload
  // (the workspace would then delete the stored file): the upload is scanned, and the worker reads the switch again.
  it('a failed read of the switch scans the upload and keeps the file', async () => {
    settingRead.fail = true;
    const u = await upload(serviceIn('clamav'), scanOff);
    expect(queue.add).toHaveBeenCalledTimes(1);
    expect((await row(u.versionId)).status).toBe('quarantined');
    expect(u.dto).toMatchObject({ status: 'quarantined' });
  });
});
