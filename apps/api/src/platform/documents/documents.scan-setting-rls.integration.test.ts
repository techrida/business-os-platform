// R-55: both reads of the tenant's virus scanning switch (documents.scan_enabled) run under the tenant rule on
// app.settings. The upload path and the scan job run on the bos_app pool with no request context, so a read on the
// bare pool would see no settings row once the rule is on and answer the default (scan), scanning a tenant that
// switched it off. This file turns the rule on in its own test database (unless a later unit already did).
// Needs Docker. Run: pnpm --filter @bos/api exec vitest run src/platform/documents/documents.scan-setting-rls.integration.test.ts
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

import type { Db } from '../db/db.module';
import { systemActor, withTx, type Actor, type TxScope } from '../db/tx';
import type { ClamdClient } from './clamd.client';
import type { ScanJobData } from './documents.ports';
import { DocumentsService } from './documents.service';
import { UNSCANNED_ENGINE } from './finish-unscanned';
import { ScanProcessor } from './scan.processor';
import { SignedLinks, type LinkStore } from './signed-link';
import { DiskStorageAdapter } from './storage.adapter';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';

// requestTx() reads the HTTP request context, which does not exist here; everything else in tx.ts is real.
const current = vi.hoisted((): { scope: TxScope; actor: Actor } => ({
  scope: { tenantId: '', organizationId: '' },
  actor: { kind: 'user', id: '', correlationId: 'test-correlation' },
}));
vi.mock('../db/tx', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../db/tx')>();
  return { ...actual, requestTx: () => ({ scope: current.scope, actor: current.actor }) };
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
let ownerPool: Pool;
let pool: Pool;
let db: Db;
let storageRoot: string;
let storage: DiskStorageAdapter;
let tenantA: TxScope;
/** A version of tenant A uploaded (and queued) while its scanning was still on. */
let queuedBeforeSwitch: ScanJobData;

const authz = { assert: vi.fn() };
const audit = { record: vi.fn().mockResolvedValue(undefined) };
const notify = { notifyUser: vi.fn().mockResolvedValue(undefined) };
const queue = { add: vi.fn().mockResolvedValue({}) };

/** A clamd that must never be asked: the tenant switched scanning off. */
const untouchableClamd = {
  waitUntilReady: () => Promise.reject(new Error('clamd must not be asked')),
  scan: () => Promise.reject(new Error('clamd must not be asked')),
  version: () => Promise.reject(new Error('clamd must not be asked')),
} as unknown as ClamdClient;

function service(): DocumentsService {
  const s = new DocumentsService(
    db,
    storage,
    new SignedLinks('a-scan-off-test-secret-of-32-plus-chars', new MemoryStore()),
    queue as unknown as Queue,
    authz,
    audit,
    'clamav',
  );
  s.registerOwner({
    ownerType: 'test_memo',
    resource: (scope) =>
      Promise.resolve({
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
        ownerUserId: USER,
      }),
  });
  return s;
}

async function upload(scope: TxScope) {
  const actor: Actor = { kind: 'user', id: USER, correlationId: 'test-correlation' };
  current.scope = scope;
  current.actor = actor;
  const docs = service();
  const created = await withTx(db, scope, actor, (tx) =>
    docs.create(tx, {
      ownerType: 'test_memo',
      ownerId: randomUUID(),
      filename: 'invoice.pdf',
      declaredMime: 'application/pdf',
      sizeBytes: PDF().length,
    }),
  );
  await docs.receiveContent(created.versionId, Readable.from([PDF()]), PDF().length, {
    documentId: created.documentId,
    who: { scope, actor },
  });
  return created;
}

async function row(versionId: string) {
  const { rows } = await ownerPool.query<{ status: string; scan_engine: string | null }>(
    `SELECT status, scan_engine FROM app.document_versions WHERE id = $1`,
    [versionId],
  );
  const r = rows[0];
  if (r === undefined) throw new Error('no such version');
  return r;
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  pool = new Pool({ connectionString: testDb.appUrl, max: 8 });
  db = drizzle({ client: pool });
  tenantA = await createTenantWithEntity(pool);
  storageRoot = await mkdtemp(join(tmpdir(), 'bos-scan-setting-rls-'));
  storage = new DiskStorageAdapter(storageRoot);

  // Uploaded while scanning was on, so its scan job is queued (the version waits in quarantine).
  const before = await upload(tenantA);
  expect(queue.add).toHaveBeenCalledTimes(1);
  queuedBeforeSwitch = { versionId: before.versionId, ...tenantA };

  // Tenant A switches scanning off (stored on its default company, as the settings screen does).
  await withTx(db, tenantA, systemActor('test'), async (tx) => {
    await tx
      .insert(settings)
      .values({ ...tenantA, key: 'documents.scan_enabled', version: 1, value: false });
  });

  // The tenant rule on app.settings, unless a later unit (X-T06) already turned it on.
  const { rowCount } = await ownerPool.query(
    `SELECT 1 FROM pg_policies
      WHERE schemaname = 'app' AND tablename = 'settings' AND policyname = 'tenant_isolation'`,
  );
  if (rowCount === 0) await ownerPool.query(`SELECT app.enable_tenant_rls('app.settings')`);
});

afterAll(async () => {
  await pool?.end();
  await ownerPool?.end();
  await testDb?.drop();
  if (storageRoot) await rm(storageRoot, { recursive: true, force: true });
});

beforeEach(() => {
  audit.record.mockClear();
  queue.add.mockReset().mockResolvedValue({});
});

describe('the scanning switch is read under the tenant rule on app.settings', () => {
  it("the upload reads the tenant's switch under the tenant rule", async () => {
    const u = await upload(tenantA);
    expect(queue.add).not.toHaveBeenCalled();
    expect(await row(u.versionId)).toEqual({ status: 'clean', scan_engine: UNSCANNED_ENGINE });
  });

  it("the scan job reads the tenant's switch under the tenant rule", async () => {
    const processor = new ScanProcessor(db, storage, untouchableClamd, audit, notify);
    expect(await processor.scanVersion(queuedBeforeSwitch, false)).toBe('clean');
    expect(await row(queuedBeforeSwitch.versionId)).toEqual({
      status: 'clean',
      scan_engine: UNSCANNED_ENGINE,
    });
  });
});
