// R-55: both reads of the tenant's virus scanning switch (documents.scan_enabled) run under the tenant rule on
// app.settings. A read outside the tenant's scope would see no settings row and answer the default (scan), scanning a
// tenant that switched it off. Queries run as bos_app through tenantScopedPool, as in production: the upload in a
// request store bound as the tenancy interceptor does, the scan job in the processor's own tenant scope. Row-level
// security on the kernel tables is on since X-T06 (migration 0312); the file turns it on for app.settings itself
// only if that is ever missing.
// Needs Docker. Run: pnpm --filter @bos/api exec vitest run src/platform/documents/documents.scan-setting-rls.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';

import type { Permission } from '@bos/contracts';
import { createTenantWithEntity, settings, type TenantWithEntity } from '@bos/db';
import type { Queue } from 'bullmq';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Principal } from '../authz/can';
import { type Db, tenantScopedPool } from '../db/db.module';
import { runWithTenantScope } from '../db/tenant-scope';
import { requestTx, systemActor, withTx, type TxScope } from '../db/tx';
import { bindIdentity, bindPrincipal, runWithRequestStore } from '../tenancy/request-context';
import type { ClamdClient } from './clamd.client';
import type { ScanJobData } from './documents.ports';
import { DocumentsService } from './documents.service';
import { UNSCANNED_ENGINE } from './finish-unscanned';
import { ScanProcessor } from './scan.processor';
import { SignedLinks, type LinkStore } from './signed-link';
import { DiskStorageAdapter } from './storage.adapter';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';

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
let tenantA: TenantWithEntity;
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

const scopeOf = (t: TenantWithEntity): TxScope => ({
  tenantId: t.tenantId,
  organizationId: t.organizationId,
});

/** Runs `fn` in a request store with a staff user of `t` bound, as the middleware and the interceptor do. */
function inRequest<T>(t: TenantWithEntity, fn: () => T): T {
  const p: Principal = {
    userId: USER,
    zitadelUserId: `zitadel-${USER}`,
    tenantId: t.tenantId,
    organizationId: t.organizationId,
    orgKind: 'staff',
    partyId: null,
    idpOrgId: t.idpOrgId,
    roles: [],
    departmentId: null,
    status: 'active',
    grants: new Map<Permission, 'all'>([['documents.upload', 'all']]),
  };
  return runWithRequestStore('it-scan-setting-rls', () => {
    bindIdentity({
      tenantId: p.tenantId,
      organizationId: p.organizationId,
      orgKind: p.orgKind,
      partyId: p.partyId,
      idpOrgId: p.idpOrgId,
      userId: p.zitadelUserId,
      roles: p.roles,
      departmentId: p.departmentId,
      tokenExp: Math.floor(Date.now() / 1000) + 300,
    });
    bindPrincipal(p);
    return fn();
  });
}

function upload(t: TenantWithEntity) {
  return inRequest(t, async () => {
    const { actor } = requestTx();
    const docs = service();
    const created = await withTx(db, scopeOf(t), actor, (tx) =>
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
    });
    return created;
  });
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
  db = drizzle({ client: tenantScopedPool(pool) });
  tenantA = await createTenantWithEntity(ownerPool);
  storageRoot = await mkdtemp(join(tmpdir(), 'bos-scan-setting-rls-'));
  storage = new DiskStorageAdapter(storageRoot);

  // Uploaded while scanning was on, so its scan job is queued (the version waits in quarantine).
  const before = await upload(tenantA);
  expect(queue.add).toHaveBeenCalledTimes(1);
  queuedBeforeSwitch = { versionId: before.versionId, ...scopeOf(tenantA) };

  // Tenant A switches scanning off (stored on its default company, as the settings screen does).
  await inRequest(tenantA, () =>
    withTx(db, scopeOf(tenantA), systemActor('test'), async (tx) => {
      await tx
        .insert(settings)
        .values({ ...scopeOf(tenantA), key: 'documents.scan_enabled', version: 1, value: false });
    }),
  );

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
    // process() runs each job in its tenant's scope (X-T05); scanVersion is called here inside the same scope.
    expect(
      await runWithTenantScope(tenantA.tenantId, () =>
        processor.scanVersion(queuedBeforeSwitch, false),
      ),
    ).toBe('clean');
    expect(await row(queuedBeforeSwitch.versionId)).toEqual({
      status: 'clean',
      scan_engine: UNSCANNED_ENGINE,
    });
  });
});
