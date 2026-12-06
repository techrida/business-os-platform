// RoleCache reads the tenant it is asked for, even while the scope store holds another tenant. With row-level
// security on its tables, a read made under the wrong tenant sees no rows, and no rows mean the default grants: a
// silent change of what a user may do.
// Real: Postgres 16 (Testcontainers, all migrations as bos_owner, reads as bos_app through tenantScopedPool).
// Needs Docker. Run: pnpm --filter @bos/api exec vitest run src/platform/authz/role-cache-scope.test.ts
import type { Permission, RoleKey, Scope } from '@bos/contracts';
import { createTenantWithEntity, rolePermissions, type TenantWithEntity } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { type Db, tenantScopedPool } from '../db/db.module';
import { runWithTenantScope } from '../db/tenant-scope';
import { systemActor, type TxScope, withTx } from '../db/tx';
import { RoleCache } from './role-cache';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const RLS_TABLES = [
  'role_permissions',
  'role_permission_levels',
  'access_revisions',
  'authz_versions',
] as const;

let testDb: TestDatabase;
let ownerPool: Pool;
let appPool: Pool;
let rawDb: Db;
let a: TenantWithEntity;
let b: TenantWithEntity;
let cache: RoleCache;

type Row = [role: RoleKey, permission: Permission, scope: Scope];

/** Replaces the tenant's role_permissions with `rows`, through withTx like every app write. */
async function setRows(scope: TxScope, rows: readonly Row[]): Promise<void> {
  await withTx(rawDb, scope, systemActor('test'), async (tx) => {
    await tx.delete(rolePermissions).where(eq(rolePermissions.tenantId, scope.tenantId));
    if (rows.length > 0) {
      await tx.insert(rolePermissions).values(
        rows.map(([roleKey, permission, s]) => ({
          tenantId: scope.tenantId,
          roleKey,
          permission,
          scope: s,
        })),
      );
    }
  });
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  appPool = new Pool({ connectionString: testDb.appUrl, max: 4 });
  rawDb = drizzle({ client: appPool });
  const scopedDb = drizzle({ client: tenantScopedPool(appPool) });
  a = await createTenantWithEntity(ownerPool);
  b = await createTenantWithEntity(ownerPool);
  await setRows(a, [['sales', 'memo.read', 'all']]);
  await withTx(rawDb, a, systemActor('test'), async (tx) => {
    await tx.execute(sql`
      INSERT INTO app.authz_versions (tenant_id, version) VALUES (${a.tenantId}, 7)
      ON CONFLICT (tenant_id) DO UPDATE SET version = 7`);
  });
  for (const table of RLS_TABLES) {
    // Once X-T06 has turned row-level security on, the table already has its policy and a second call would raise.
    const { rowCount } = await ownerPool.query(
      `SELECT 1 FROM pg_policies WHERE schemaname = 'app' AND tablename = $1`,
      [table],
    );
    if (rowCount === 0) await ownerPool.query('SELECT app.enable_tenant_rls($1)', [`app.${table}`]);
  }
  cache = new RoleCache(scopedDb, () => 1_000_000);
});

afterAll(async () => {
  await appPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
});

describe('role cache reads under another tenant scope', () => {
  it('reads the tenant it is asked for, whatever tenant the scope holds', async () => {
    const grants = await runWithTenantScope(
      b.tenantId,
      async () => await cache.grantsFor(a.tenantId, a.organizationId, ['sales']),
    );
    expect(grants.get('memo.read')).toBe('all');
  });

  it('reads the authz version of the tenant it is asked for, whatever tenant the scope holds', async () => {
    const fresh = new RoleCache(drizzle({ client: tenantScopedPool(appPool) }), () => 1_000_000);
    const epoch = await runWithTenantScope(b.tenantId, async () => await fresh.epoch(a.tenantId));
    expect(epoch).toBe('0:7');
  });
});
