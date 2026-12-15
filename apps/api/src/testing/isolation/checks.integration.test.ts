// The isolation checks X-G02's two-tenant recovery exercise reuses: the file check against real Postgres (FI1 to FI3)
// and the log line check (A1). Needs Docker.
// Run: pnpm --filter @bos/api exec vitest run src/testing/isolation/checks.integration.test.ts
import { randomUUID } from 'node:crypto';

import { createTenantWithEntity, type TenantWithEntity } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { type CrossTenantContext, inBuilderTx } from '../cross-tenant/builder';
import { assertFileIsolation, assertLogCarriesTenant } from './checks';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let testDb: TestDatabase;
let ownerPool: Pool;
let a: TenantWithEntity;
let b: TenantWithEntity;
let ctx: CrossTenantContext;

/** One document and one stored version in `scope`, whose storage key is `key(versionId)`. Returns the version id. */
async function addVersion(
  scope: TenantWithEntity,
  key: (versionId: string) => string,
): Promise<string> {
  const documentId = randomUUID();
  const versionId = randomUUID();
  await inBuilderTx(ctx, scope, async (client) => {
    await client.query(
      `INSERT INTO app.documents (id, tenant_id, organization_id, owner_type, owner_id)
       VALUES ($1, $2, $3, 'it_isolation', $4)`,
      [documentId, scope.tenantId, scope.organizationId, randomUUID()],
    );
    await client.query(
      `INSERT INTO app.document_versions
         (id, tenant_id, organization_id, document_id, version, filename, declared_mime, size_bytes, storage_key)
       VALUES ($1, $2, $3, $4, 1, 'evidence.pdf', 'application/pdf', 10, $5)`,
      [versionId, scope.tenantId, scope.organizationId, documentId, key(versionId)],
    );
  });
  return versionId;
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  a = await createTenantWithEntity(ownerPool);
  b = await createTenantWithEntity(ownerPool);
  const unusedPortal = { userId: '', partyId: '', idpOrgId: '' };
  ctx = {
    ownerPool,
    tenantA: a,
    tenantB: b,
    userA: '',
    portalA: unusedPortal,
    portalB: unusedPortal,
  };
});

afterAll(async () => {
  await ownerPool?.end();
  await testDb?.drop();
});

describe('file isolation check', () => {
  it("passes when each tenant's files sit in its own folder", async () => {
    await addVersion(a, (id) => `${a.tenantId}/${id}`);
    await addVersion(b, (id) => `${b.tenantId}/${id}`);
    await expect(assertFileIsolation(ctx)).resolves.toBeUndefined();
  });

  it('fails on a stored file outside its tenant folder', async () => {
    const stray = await addVersion(b, (id) => `${a.tenantId}/${id}`);
    try {
      const failure = assertFileIsolation(ctx);
      await expect(failure).rejects.toThrow('outside their tenant folder');
      await expect(failure).rejects.toThrow(stray);
    } finally {
      await inBuilderTx(ctx, b, async (client) => {
        await client.query('DELETE FROM app.document_versions WHERE id = $1', [stray]);
      });
    }
  });

  it('fails when a tenant has no stored file', async () => {
    // A fresh tenant with a file stands first, so the test does not lean on FI1's files.
    const withFile = await createTenantWithEntity(ownerPool);
    await addVersion(withFile, (id) => `${withFile.tenantId}/${id}`);
    const c = await createTenantWithEntity(ownerPool);
    const failure = assertFileIsolation({ ...ctx, tenantA: withFile, tenantB: c });
    await expect(failure).rejects.toThrow('has no stored file');
    await expect(failure).rejects.toThrow(c.tenantId);
  });
});

describe('log line check', () => {
  it('the log line check accepts the right tenant and refuses others', () => {
    expect(() => assertLogCarriesTenant('{"tenantId":"t1"}', 't1')).not.toThrow();
    expect(() => assertLogCarriesTenant('{"tenantId":"t1"}', 't2')).toThrow('expected t2');
    expect(() => assertLogCarriesTenant('{"msg":"x"}', 't1')).toThrow('tenantId undefined');
    expect(() => assertLogCarriesTenant('not json', 't1')).toThrow('not JSON');
  });
});
