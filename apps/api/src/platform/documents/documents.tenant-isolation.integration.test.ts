// Tenant B cannot open tenant A's stored file through DocumentsService: neither the document (FS1) nor a download
// link for its version (FS2). Pins behaviour main already has.
// Real: Postgres 16 (Testcontainers, all migrations as bos_owner, queries as bos_app through tenantScopedPool), the
// request store bound as the tenancy interceptor does, withTx, DocumentsService over a temp DiskStorageAdapter.
// Fakes: audit and the scan queue; a version's clean verdict is written straight to the row.
// Needs Docker. Run: pnpm --filter @bos/api exec vitest run src/platform/documents/documents.tenant-isolation.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';

import type { AccessScope, Permission } from '@bos/contracts';
import { createTenantWithEntity, type TenantWithEntity } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { NotFoundException } from '@nestjs/common';
import type { Queue } from 'bullmq';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { can, type Principal, type ResourceRef } from '../authz/can';
import { principal } from '../authz/principal';
import { type Db, tenantScopedPool } from '../db/db.module';
import { requestTx, withTx, type TxScope } from '../db/tx';
import { bindIdentity, bindPrincipal, runWithRequestStore } from '../tenancy/request-context';
import { DocumentsService } from './documents.service';
import { type LinkStore, SignedLinks } from './signed-link';
import { DiskStorageAdapter } from './storage.adapter';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const SECRET = 'an-integration-test-secret-of-32-plus-chars';
const PDF = () => Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n');
const MEMO = 'it_memo';

class MemoryStore implements LinkStore {
  private readonly keys = new Set<string>();
  claim(key: string): Promise<boolean> {
    if (this.keys.has(key)) return Promise.resolve(false);
    this.keys.add(key);
    return Promise.resolve(true);
  }
}

let testDb: TestDatabase;
let ownerPool: Pool;
let pool: Pool;
let db: Db;
let storageRoot: string;
let service: DocumentsService;
let a: TenantWithEntity;
let b: TenantWithEntity;

const scopeOf = (t: TenantWithEntity): TxScope => ({
  tenantId: t.tenantId,
  organizationId: t.organizationId,
});

function callerWith(
  t: TenantWithEntity,
  grants: Partial<Record<Permission, AccessScope>>,
): Principal {
  return {
    userId: randomUUID(),
    zitadelUserId: `zitadel-${randomUUID()}`,
    tenantId: t.tenantId,
    organizationId: t.organizationId,
    orgKind: 'staff',
    partyId: null,
    idpOrgId: t.idpOrgId,
    roles: [],
    departmentId: null,
    status: 'active',
    grants: new Map(Object.entries(grants)) as Map<Permission, AccessScope>,
  };
}

/** AuthzService.assert: `can()` on the principal bound to the request. */
const authz = {
  assert(action: Permission, ref?: ResourceRef): void {
    const decision = can(principal(), action, ref);
    if (!decision.allowed) throw new Error(`forbidden: ${decision.reason}`);
  },
};

/** Runs `fn` in a request store with `p` bound, as the middleware and the interceptor do. */
function inRequest<T>(p: Principal, fn: () => T): T {
  return runWithRequestStore('it-documents-tenant-isolation', () => {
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

interface Stored {
  documentId: string;
  versionId: string;
}

/** A clean memo file of tenant `t`, uploaded by someone of `t` holding `documents.upload`. */
function cleanFile(t: TenantWithEntity): Promise<Stored> {
  const scope = scopeOf(t);
  return inRequest(callerWith(t, { 'documents.upload': 'all' }), async () => {
    const { actor } = requestTx();
    const bytes = PDF();
    const c = await withTx(db, scope, actor, (tx) =>
      service.create(tx, {
        ownerType: MEMO,
        ownerId: randomUUID(),
        filename: 'evidence.pdf',
        declaredMime: 'application/pdf',
        sizeBytes: bytes.length,
      }),
    );
    await service.receiveContent(c.versionId, Readable.from(bytes), bytes.length, {
      documentId: c.documentId,
    });
    // The verdict a scan would have written; through withTx: the audit trigger needs an actor.
    await withTx(db, scope, actor, async (tx) => {
      await tx.execute(
        sql`UPDATE app.document_versions SET status = 'clean' WHERE id = ${c.versionId}`,
      );
      await tx.execute(
        sql`UPDATE app.documents SET current_version_id = ${c.versionId}
          WHERE id = ${c.documentId}`,
      );
    });
    return { documentId: c.documentId, versionId: c.versionId };
  });
}

let fileA: Stored;

beforeAll(async () => {
  testDb = await createTestDatabase();
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  a = await createTenantWithEntity(ownerPool);
  b = await createTenantWithEntity(ownerPool);
  pool = new Pool({ connectionString: testDb.appUrl, max: 8 });
  db = drizzle({ client: tenantScopedPool(pool) });

  storageRoot = await mkdtemp(join(tmpdir(), 'bos-docs-tenant-isolation-'));
  service = new DocumentsService(
    db,
    new DiskStorageAdapter(storageRoot),
    new SignedLinks(SECRET, new MemoryStore(), () => Date.now()),
    { add: vi.fn().mockResolvedValue({}) } as unknown as Queue,
    authz,
    { record: vi.fn().mockResolvedValue(undefined) },
  );
  // The memo is a record of the acting entity owned by someone else: an `all` grant reaches it.
  service.registerOwner({
    ownerType: MEMO,
    resource: (s: TxScope): Promise<ResourceRef> =>
      Promise.resolve({
        tenantId: s.tenantId,
        organizationId: s.organizationId,
        ownerUserId: randomUUID(),
      }),
  });
  fileA = await cleanFile(a);
});

afterAll(async () => {
  await pool?.end();
  await ownerPool?.end();
  await testDb?.drop();
  if (storageRoot !== undefined) await rm(storageRoot, { recursive: true, force: true });
});

describe('documents across tenants', () => {
  it("tenant B cannot read tenant A's document", async () => {
    const principalB = callerWith(b, { 'documents.read': 'all' });
    await expect(
      inRequest(principalB, () => service.get(scopeOf(b), fileA.documentId)),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it("tenant B cannot get a download link for tenant A's version", async () => {
    const principalB = callerWith(b, { 'documents.read': 'all' });
    await expect(
      inRequest(principalB, () => service.issueLink(scopeOf(b), fileA.versionId, fileA.documentId)),
    ).rejects.toBeInstanceOf(NotFoundException);
    // Control: the same call as tenant A resolves.
    const principalA = callerWith(a, { 'documents.read': 'all' });
    await expect(
      inRequest(principalA, () => service.issueLink(scopeOf(a), fileA.versionId, fileA.documentId)),
    ).resolves.toBeDefined();
  });
});
