// The users reconcile job runs once per tenant (X-T05). Before the tenant policies on app.idp_orgs and app.users,
// each pass must still see only its own tenant: listStaffIdpOrgs and listReopenCandidates filter by the tenant
// scope, so a pass reconciles its own staff orgs only and the deactivation cap counts per tenant. Real: Postgres
// (Testcontainers, needs Docker), migrations, the bos_app role, SqlUsersStore, UserMirror. Faked: ZITADEL, the queue.
// Run: pnpm --filter @bos/api exec vitest run src/platform/users/users.tenant-pass.integration.test.ts
import { createStaffUser, createTwoTenants, type TenantWithEntity } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { Logger } from '@nestjs/common';
import type { Queue } from 'bullmq';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { type Db, tenantScopedPool } from '../db/db.module';
import { runWithTenantScope } from '../db/tenant-scope';
import { UserMirror } from './user-mirror';
import type { UsersSyncData } from './users.constants';
import { FakeSignOutMarks, FakeZitadel, fakeQueue, zUser } from './users.fakes';
import { SqlUsersStore } from './users.store';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let testDb: TestDatabase;
let pool: Pool;
/** Owner pool (row-level security does not apply) for the test's own read-backs and seeding lookups. */
let ownerPool: Pool;
let db: Db;
let store: SqlUsersStore;
let a: TenantWithEntity;
let b: TenantWithEntity;
/** Per tenant: the zitadel org id of its staff idp org and the zitadel ids of its seeded users. */
const seeded: Record<string, { zitadelOrgId: string; listed: string; hidden: string[] }> = {};

async function zitadelIdOf(userId: string): Promise<string> {
  const { rows } = await ownerPool.query<{ z: string }>(
    'SELECT zitadel_user_id AS z FROM app.users WHERE id = $1',
    [userId],
  );
  return rows[0]!.z;
}

async function statusOf(zitadelUserId: string): Promise<string> {
  const { rows } = await ownerPool.query<{ status: string }>(
    'SELECT status FROM app.users WHERE zitadel_user_id = $1',
    [zitadelUserId],
  );
  return rows[0]!.status;
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  pool = new Pool({ connectionString: testDb.appUrl, max: 4 });
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  // As the API wires DB (X-T03): each statement runs in the tenant of the pass, so the tenant policies apply (X-T06).
  db = drizzle({ client: tenantScopedPool(pool) });
  store = new SqlUsersStore(db);
  ({ a, b } = await createTwoTenants(pool));
  for (const t of [a, b]) {
    const { rows } = await ownerPool.query<{ z: string }>(
      'SELECT zitadel_org_id AS z FROM app.idp_orgs WHERE id = $1',
      [t.idpOrgId],
    );
    const users = [];
    for (let i = 0; i < 3; i += 1) {
      const { userId } = await createStaffUser(pool, {
        tenantId: t.tenantId,
        organizationId: t.organizationId,
        idpOrgId: t.idpOrgId,
      });
      users.push(await zitadelIdOf(userId));
    }
    seeded[t.tenantId] = { zitadelOrgId: rows[0]!.z, listed: users[0]!, hidden: users.slice(1) };
  }
});

afterAll(async () => {
  await pool?.end();
  await ownerPool?.end();
  await testDb?.drop();
});

describe('users store reads inside a tenant pass', () => {
  it("lists only the scope tenant's staff orgs and reopen candidates", async () => {
    for (const t of [a, b]) {
      const orgs = await runWithTenantScope(t.tenantId, async () => await store.listStaffIdpOrgs());
      expect(orgs.map((o) => o.idpOrgId)).toEqual([t.idpOrgId]);
      const candidates = await runWithTenantScope(
        t.tenantId,
        async () => await store.listReopenCandidates(),
      );
      expect(candidates.length).toBe(3);
      expect(new Set(candidates.map((u) => u.tenantId))).toEqual(new Set([t.tenantId]));
    }
  });

  it('a reconcile pass touches only its own tenant and its deactivation cap counts per tenant', async () => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const zitadel = new FakeZitadel();
    const listed: string[] = [];
    for (const t of [a, b]) {
      const s = seeded[t.tenantId]!;
      zitadel.users.set(s.listed, zUser(s.listed, { orgId: s.zitadelOrgId }));
      for (const id of s.hidden) {
        zitadel.users.set(id, zUser(id, { orgId: s.zitadelOrgId, status: 'inactive' }));
        zitadel.hiddenFromList.add(id);
      }
    }
    const client = zitadel.asClient();
    const listUsers = client.listUsers.bind(client);
    client.listUsers = (orgId: string, cursor?: string | null) => {
      listed.push(orgId);
      return listUsers(orgId, cursor);
    };
    const mirror = new UserMirror(
      db,
      store,
      client,
      fakeQueue() as unknown as Queue<UsersSyncData>,
      new FakeSignOutMarks(),
    );
    const sa = seeded[a.tenantId]!;
    const sb = seeded[b.tenantId]!;

    await runWithTenantScope(a.tenantId, () =>
      mirror.reconcile({ maxDeactivations: 1, yieldMs: 0 }),
    );

    expect(new Set(listed)).toEqual(new Set([sa.zitadelOrgId]));
    const inactiveA = (await Promise.all(sa.hidden.map(statusOf))).filter((s) => s === 'inactive');
    expect(inactiveA).toHaveLength(1);
    expect(await Promise.all(sb.hidden.map(statusOf))).toEqual(['active', 'active']);

    await runWithTenantScope(b.tenantId, () =>
      mirror.reconcile({ maxDeactivations: 1, yieldMs: 0 }),
    );

    const inactiveB = (await Promise.all(sb.hidden.map(statusOf))).filter((s) => s === 'inactive');
    expect(inactiveB).toHaveLength(1);
  });
});
