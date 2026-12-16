// The frozen spec cache of ApprovalsService: keyed by tenant, so a spec read for tenant A is never served to tenant
// B (C1); deeply frozen, so no caller can change a shared copy (C2); and still a cache (C3).
// Real: Postgres 16 (Testcontainers, all migrations as bos_owner, reads as bos_app inside withTx).
// Needs Docker. Run: pnpm --filter @bos/api exec vitest run src/modules/approvals/spec-cache.integration.test.ts
import { createTenantWithEntity, type TenantWithEntity } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import type { Db } from '../../platform/db/db.module';
import { systemActor, type TxScope, withTx } from '../../platform/db/tx';
import { type CrossTenantContext, inBuilderTx } from '../../testing/cross-tenant/builder';
import type { Caller } from './ports';
import { ApprovalsService } from './requests.service';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const SPEC = JSON.stringify({
  documentType: 'test_memo',
  steps: [{ id: 'a', kind: 'role', role: 'accountant', reason: 'Accountant checks' }],
  rules: [],
});

let testDb: TestDatabase;
let ownerPool: Pool;
let appPool: Pool;
let db: Db;
let a: TenantWithEntity;
let b: TenantWithEntity;
let vA = '';
let service: ApprovalsService;

const scopeOf = (t: TenantWithEntity): TxScope => ({
  tenantId: t.tenantId,
  organizationId: t.organizationId,
});

const audit = { record: vi.fn(() => Promise.resolve(undefined)) };
const notify = {
  notifyUser: vi.fn(() => Promise.resolve(undefined)),
  notifyRole: vi.fn(() => Promise.resolve(undefined)),
};
const caller = {
  current: (): Caller => {
    throw new Error('no caller in the spec cache test');
  },
};
const clock = () => new Date('2026-11-08T04:00:00Z');

/** One workflow definition and one published version of `SPEC` in `t`. Returns the version id. */
function addVersion(ctx: CrossTenantContext, t: TenantWithEntity): Promise<string> {
  return inBuilderTx(ctx, scopeOf(t), async (c) => {
    const def = await c.query<{ id: string }>(
      `INSERT INTO app.workflow_definitions (tenant_id, organization_id, key, name, document_type)
       VALUES ($1, $2, 'memo', 'Memo', 'test_memo') RETURNING id`,
      [t.tenantId, t.organizationId],
    );
    const ver = await c.query<{ id: string }>(
      `INSERT INTO app.workflow_versions (tenant_id, organization_id, definition_id, version, spec)
       VALUES ($1, $2, $3, 1, $4) RETURNING id`,
      [t.tenantId, t.organizationId, def.rows[0]?.id, SPEC],
    );
    return ver.rows[0]!.id;
  });
}

/** `frozenSpec` of `versionId`, read in tenant `t` inside a transaction that sets the tenant. */
const specIn = (t: TenantWithEntity, versionId: string) =>
  withTx(db, scopeOf(t), systemActor('test'), (tx) =>
    service.frozenSpec(tx, t.tenantId, versionId),
  );

beforeAll(async () => {
  testDb = await createTestDatabase();
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  appPool = new Pool({ connectionString: testDb.appUrl, max: 4 });
  db = drizzle({ client: appPool });
  a = await createTenantWithEntity(ownerPool);
  b = await createTenantWithEntity(ownerPool);
  const unusedPortal = { userId: '', partyId: '', idpOrgId: '' };
  const ctx: CrossTenantContext = {
    ownerPool,
    tenantA: a,
    tenantB: b,
    userA: '',
    portalA: unusedPortal,
    portalB: unusedPortal,
  };
  vA = await addVersion(ctx, a);
  await addVersion(ctx, b);
  service = new ApprovalsService(
    db,
    audit,
    notify,
    {} as unknown as ConstructorParameters<typeof ApprovalsService>[3],
    caller,
    clock,
  );
});

afterAll(async () => {
  await appPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
});

describe('frozen spec cache', () => {
  it('a spec read for tenant A is never served to tenant B', async () => {
    await expect(specIn(a, vA)).resolves.toBeDefined();
    await expect(specIn(b, vA)).rejects.toThrow(`workflow version ${vA} is missing`);
  });

  it('a cached spec is frozen all the way down', async () => {
    const spec = await specIn(a, vA);
    expect(Object.isFrozen(spec)).toBe(true);
    expect(Object.isFrozen(spec.steps)).toBe(true);
    expect(Object.isFrozen(spec.steps[0])).toBe(true);
    expect(() => {
      (spec.steps[0] as { reason: string }).reason = 'changed';
    }).toThrow(TypeError);
  });

  it('the same version read twice in one tenant is one object', async () => {
    const first = await specIn(a, vA);
    const second = await specIn(a, vA);
    expect(second).toBe(first);
  });
});
