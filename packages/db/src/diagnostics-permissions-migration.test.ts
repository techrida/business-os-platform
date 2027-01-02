import { Pool } from 'pg';
import { expect, it } from 'vitest';

import { assertAudit } from './check-audit.js';
import { assertRls } from './check-rls.js';
import { assertTenancy } from './check-tenancy.js';
import { createStaffUser, createTenantWithEntity, inFixtureTx } from './testing/fixtures.js';
import { migrateWhere, rerunMigration } from './testing/migration-harness.js';
import { createTestDatabase } from './testing/test-database.js';

it('0986 preserves opted-out users on retry and seeds only existing role policies', async () => {
  const db = await createTestDatabase({ migrated: false });
  const pool = new Pool({ connectionString: db.ownerUrl, max: 2 });
  try {
    await migrateWhere(db.ownerUrl, (n) => n < 986);
    const org = await createTenantWithEntity(pool);
    const other = await createTenantWithEntity(pool);
    const before = await createStaffUser(pool, org);
    await inFixtureTx(pool, org, async (tx) => {
      await tx.query(
        "INSERT INTO app.role_permissions (tenant_id, role_key, permission, scope) VALUES ($1,'founder','memo.read','all')",
        [org.tenantId],
      );
    });
    const apply = () => rerunMigration(pool, '0986_diagnostics_permissions_and_opt_in.sql');
    await apply();
    const after = await createStaffUser(pool, org);
    const preference = async (id: string) =>
      (await pool.query('SELECT telemetry_opt_in FROM app.users WHERE id=$1', [id])).rows[0]
        ?.telemetry_opt_in;
    expect(await preference(before.userId)).toBe(true);
    expect(await preference(after.userId)).toBe(true);
    await inFixtureTx(pool, org, async (tx) => {
      await tx.query('UPDATE app.users SET telemetry_opt_in=false WHERE id=$1', [before.userId]);
    });
    const version = async () =>
      (
        await pool.query('SELECT version FROM app.authz_versions WHERE tenant_id=$1', [
          org.tenantId,
        ])
      ).rows[0]?.version;
    const initial = await version();
    expect(initial).toBeDefined();
    await apply();
    expect(await version()).toEqual(initial);
    expect(await preference(before.userId)).toBe(false);
    const grants = await pool.query(
      "SELECT tenant_id,role_key,scope,seeded FROM app.role_permissions WHERE tenant_id IN ($1,$2) AND permission LIKE 'diagnostics.%'",
      [org.tenantId, other.tenantId],
    );
    expect(grants.rows).toEqual(
      Array.from({ length: 5 }, () => ({
        tenant_id: org.tenantId,
        role_key: 'founder',
        scope: 'all',
        seeded: true,
      })),
    );
    await assertTenancy(pool);
    await assertRls(pool);
    await assertAudit(pool);
  } finally {
    await pool.end();
    await db.drop();
  }
}, 180_000);
