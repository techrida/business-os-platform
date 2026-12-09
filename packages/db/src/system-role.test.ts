// Integration tests for the bos_system probe (X-T03). Needs Docker. The probe checks current_user = 'bos_system', so
// the cases that need a broken role change bos_system itself and afterEach restores it. The role attribute is
// cluster-wide: a session advisory lock held for the whole file keeps this file and migrate.system-role.test.ts
// (the other file that changes it) from running their cases at the same time.
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { readMigrationFiles } from 'drizzle-orm/migrator';
import { Client, Pool } from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import {
  SYSTEM_ROLE_SELECT_TABLES,
  pendingTenantPolicyMigrations,
  probeSystemRole,
} from './system-role.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

/** Shared with migrate.system-role.test.ts: both files change the cluster-wide role bos_system. */
const SYSTEM_ROLE_LOCK = 7_000_002;

let testDb: TestDatabase;
let admin: Pool;
let lock: Client;
let folder: string;

const probeTableExists = async (): Promise<boolean> =>
  (
    await admin.query<{ present: boolean }>(
      "SELECT to_regclass('app.system_role_probe') IS NOT NULL AS present",
    )
  ).rows[0]!.present;

/** A migrations folder of three files: one already applied, one policy on an existing table, one on a new table. */
async function writePolicyFolder(): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), 'bos-system-role-'));
  mkdirSync(join(dir, 'meta'));
  const files: [string, string][] = [
    ['9000_applied', "SELECT app.enable_tenant_rls('app.organizations');"],
    ['9001_policy_existing', "SELECT app.enable_tenant_rls('app.tenants');"],
    [
      '9002_policy_new',
      'CREATE TABLE app.brand_new (id uuid PRIMARY KEY, tenant_id uuid NOT NULL);\n--> statement-breakpoint\n' +
        "SELECT app.enable_tenant_rls('app.brand_new');",
    ],
  ];
  const entries = files.map(([tag], idx) => ({
    idx,
    version: '7',
    when: 1_900_000_000_000 + idx,
    tag,
    breakpoints: true,
  }));
  writeFileSync(
    join(dir, 'meta', '_journal.json'),
    JSON.stringify({ version: '7', dialect: 'postgresql', entries }),
  );
  for (const [tag, text] of files) writeFileSync(join(dir, `${tag}.sql`), text);
  const [applied] = readMigrationFiles({ migrationsFolder: dir });
  await admin.query('INSERT INTO drizzle.__drizzle_migrations (hash, created_at) VALUES ($1, $2)', [
    applied!.hash,
    applied!.folderMillis,
  ]);
  return dir;
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  // Advisory locks are per database: both files lock in database postgres, as test-database.ts does.
  lock = new Client({ connectionString: testDb.urlFor('test', 'test', 'postgres') });
  await lock.connect();
  await lock.query('SELECT pg_advisory_lock($1)', [SYSTEM_ROLE_LOCK]);
  admin = new Pool({ connectionString: testDb.adminUrl, max: 1 });
  folder = await writePolicyFolder();
});

afterEach(async () => {
  // Restore even when a case failed, or every later file that uses systemUrl breaks.
  await admin.query('ALTER ROLE bos_system BYPASSRLS');
  await admin.query('GRANT SELECT ON app.idp_orgs TO bos_system');
  await admin.query('REVOKE ALL ON app.customers FROM bos_system');
  await admin.query('REVOKE ALL ON app.customers FROM PUBLIC');
  await admin.query('REVOKE INSERT, UPDATE ON app.outbox FROM bos_system');
  await admin.query('GRANT SELECT ON app.outbox TO bos_system');
  await admin.query('GRANT USAGE ON SCHEMA app TO bos_system');
});

afterAll(async () => {
  rmSync(folder, { recursive: true, force: true });
  await admin?.end();
  await lock?.query('SELECT pg_advisory_unlock($1)', [SYSTEM_ROLE_LOCK]);
  await lock?.end();
  await testDb?.drop();
});

// Cases in one file run one after another (vitest's default), so a changed role never overlaps a check.
describe('the bos_system role', () => {
  it('the grants of bos_system equal the list', async () => {
    const { rows } = await admin.query<{ name: string; can_select: boolean; can_write: boolean }>(
      `SELECT n.nspname || '.' || c.relname AS name,
              has_table_privilege('bos_system', c.oid, 'SELECT') AS can_select,
              has_table_privilege('bos_system', c.oid, 'INSERT, UPDATE, DELETE, TRUNCATE') AS can_write
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname IN ('app', 'audit', 'ops') AND c.relkind IN ('r', 'p', 'v', 'm')`,
    );
    expect(
      rows
        .filter((r) => r.can_select)
        .map((r) => r.name)
        .sort(),
    ).toEqual([...SYSTEM_ROLE_SELECT_TABLES].sort());
    expect(rows.filter((r) => r.can_write).map((r) => r.name)).toEqual([]);
  });

  it('a correct role passes', async () => {
    expect(await probeSystemRole(testDb.systemUrl, testDb.ownerUrl)).toEqual({
      ok: true,
      failures: [],
    });
    expect(await probeTableExists()).toBe(false);
  });

  it('an absent role is rejected', async () => {
    const result = await probeSystemRole(testDb.urlFor('bos_nobody', 'x'), testDb.ownerUrl);
    expect(result.ok).toBe(false);
    expect(result.failures).toEqual([{ check: 'connect', detail: 'cannot connect as bos_system' }]);
  });

  it('a role without BYPASSRLS is rejected', async () => {
    await admin.query('ALTER ROLE bos_system NOBYPASSRLS');
    const result = await probeSystemRole(testDb.systemUrl, testDb.ownerUrl);
    expect(result.ok).toBe(false);
    expect(result.failures.filter((f) => f.check === 'bypass_rls')).toEqual([
      { check: 'bypass_rls', detail: 'role attribute BYPASSRLS is not set' },
      { check: 'bypass_rls', detail: 'read through a tenant policy returned 0 of 2 tenants' },
    ]);
  });

  it('a missing lookup grant is rejected', async () => {
    await admin.query('REVOKE SELECT ON app.idp_orgs FROM bos_system');
    const result = await probeSystemRole(testDb.systemUrl, testDb.ownerUrl);
    expect(result.ok).toBe(false);
    expect(result.failures).toHaveLength(1);
    expect(result.failures[0]!.check).toBe('select_grants');
    expect(result.failures[0]!.detail.startsWith('app.idp_orgs')).toBe(true);
  });

  it('an extra grant is rejected', async () => {
    await admin.query('GRANT SELECT ON app.customers TO bos_system');
    await admin.query('GRANT INSERT ON app.outbox TO bos_system');
    const result = await probeSystemRole(testDb.systemUrl, testDb.ownerUrl);
    expect(result.ok).toBe(false);
    expect(result.failures).toEqual(
      expect.arrayContaining([
        { check: 'no_extra_grant', detail: 'app.customers: SELECT is not on the list' },
        { check: 'no_extra_grant', detail: 'app.outbox: has a write privilege' },
      ]),
    );
  });

  it('another role on the system URL is rejected', async () => {
    const result = await probeSystemRole(testDb.appUrl, testDb.ownerUrl);
    expect(result.ok).toBe(false);
    expect(result.failures).toEqual([
      { check: 'connect', detail: 'DATABASE_SYSTEM_URL connects as another role' },
    ]);
  });

  it('the probe leaves no table behind when a check fails', async () => {
    await admin.query('ALTER ROLE bos_system NOBYPASSRLS');
    expect((await probeSystemRole(testDb.systemUrl, testDb.ownerUrl)).ok).toBe(false);
    expect(await probeTableExists()).toBe(false);
  });

  it('pendingTenantPolicyMigrations names only policies on tables that exist', async () => {
    expect(await pendingTenantPolicyMigrations(testDb.ownerUrl, folder)).toEqual([
      '9001_policy_existing.sql',
    ]);
  });

  it('a role without USAGE on schema app is rejected, not thrown', async () => {
    // A fresh volume before provision-system-role.sh: init-dbs.sh made the role, nothing granted it the schema.
    await admin.query('REVOKE USAGE ON SCHEMA app FROM bos_system');
    const result = await probeSystemRole(testDb.systemUrl, testDb.ownerUrl);
    expect(result.ok).toBe(false);
    expect(result.failures).toContainEqual({
      check: 'select_grants',
      detail: 'schema app: USAGE is missing',
    });
    expect(await probeTableExists()).toBe(false);
  });

  it('a column grant is rejected', async () => {
    await admin.query('GRANT SELECT (id) ON app.customers TO bos_system');
    await admin.query('GRANT UPDATE (status) ON app.outbox TO bos_system');
    await admin.query('GRANT SELECT (tenant_id) ON app.customers TO PUBLIC');
    const result = await probeSystemRole(testDb.systemUrl, testDb.ownerUrl);
    expect(result.ok).toBe(false);
    expect(result.failures).toEqual(
      expect.arrayContaining([
        { check: 'no_extra_grant', detail: 'app.customers.id: column privilege SELECT' },
        { check: 'no_extra_grant', detail: 'app.outbox.status: column privilege UPDATE' },
        {
          check: 'no_extra_grant',
          detail: 'app.customers.tenant_id: column privilege SELECT (to PUBLIC)',
        },
      ]),
    );
  });

  it('PC1 bos_system reads only id and tenant_id of document_versions', async () => {
    const system = new Pool({ connectionString: testDb.systemUrl, max: 1 });
    try {
      await expect(
        system.query('SELECT id, tenant_id FROM app.document_versions LIMIT 1'),
      ).resolves.toBeDefined();
      await expect(
        system.query('SELECT * FROM app.document_versions LIMIT 1'),
      ).rejects.toMatchObject({ code: '42501' });
    } finally {
      await system.end();
    }
  });

  it('PC2 a table-wide grant on document_versions is rejected', async () => {
    try {
      await admin.query('GRANT SELECT ON app.document_versions TO bos_system');
      const result = await probeSystemRole(testDb.systemUrl, testDb.ownerUrl);
      expect(result.ok).toBe(false);
      expect(result.failures).toContainEqual({
        check: 'no_extra_grant',
        detail: 'app.document_versions: SELECT is not on the list',
      });
    } finally {
      await admin.query('REVOKE SELECT ON app.document_versions FROM bos_system');
      await admin.query('GRANT SELECT (id, tenant_id) ON app.document_versions TO bos_system');
    }
  });

  it('PC3 a missing column grant is rejected', async () => {
    try {
      await admin.query('REVOKE SELECT (tenant_id) ON app.document_versions FROM bos_system');
      const result = await probeSystemRole(testDb.systemUrl, testDb.ownerUrl);
      expect(result.ok).toBe(false);
      expect(result.failures.filter((f) => f.check === 'select_grants')).toEqual([
        { check: 'select_grants', detail: 'app.document_versions.tenant_id: SELECT is missing' },
      ]);
    } finally {
      await admin.query('GRANT SELECT (id, tenant_id) ON app.document_versions TO bos_system');
    }
  });
});
