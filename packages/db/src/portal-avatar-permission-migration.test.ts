// Integration test for migration 0239_portal_avatar_permission (PROD-U45): `profile.avatar.write` at scope own for the
// portal roles (customer_user, customer_admin, vendor_user) of every tenant that holds role_permissions rows, seeded,
// a role already holding the permission left alone, and the authz cache version bumped only where a row was added.
// Needs Docker: one unmigrated database of its own on the run's shared postgres:16-alpine. Run with:
//   pnpm --filter @bos/db exec vitest run src/portal-avatar-permission-migration.test.ts
//
// The database is migrated up to the migration before 0239, four tenants are given rows, then the real runner
// applies 0239 and nothing after it. Writes set the bos.* audit settings the triggers demand.
import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { MIGRATIONS_FOLDER, runMigrations } from './migrate.js';
import { createTenantWithEntity, type TenantWithEntity } from './testing/fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

const TAG = '0239_portal_avatar_permission';
const PERMISSION = 'profile.avatar.write';

interface JournalEntry {
  idx: number;
  when: number;
  tag: string;
}

interface Journal {
  entries: JournalEntry[];
}

type Row = [roleKey: string, permission: string, scope: string];

const PORTAL_ROWS: Row[] = [
  ['customer_user', 'portal.quotation.read', 'customer_org'],
  ['customer_admin', 'portal.users.manage', 'customer_org'],
  ['vendor_user', 'portal.vendor.read', 'customer_org'],
];

let testDb: TestDatabase;
let pool: Pool;
let url: string;
let folder: string;
let sql0239: string[];

/** Holds rows for staff and all three portal roles, none with the picture grant. */
let plain: TenantWithEntity;
/** customer_admin already holds the picture grant, at a scope 0239 would not write. */
let partly: TenantWithEntity;
/** Every portal role already holds the picture grant. */
let done: TenantWithEntity;
/** No rows at all: runs on the code defaults. */
let empty: TenantWithEntity;
const versionsBefore = new Map<string, number>();

/** One transaction as bos_owner with the audit settings the role_permissions trigger needs. */
async function writeAs<T>(
  org: TenantWithEntity,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `SELECT set_config('bos.actor_kind', 'system', true),
              set_config('bos.actor_id', 'portal-avatar-migration-test', true),
              set_config('bos.correlation_id', $1, true),
              set_config('bos.organization_id', $2, true)`,
      [randomUUID(), org.organizationId],
    );
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function seedTenant(rows: Row[]): Promise<TenantWithEntity> {
  const org = await createTenantWithEntity(pool);
  if (rows.length === 0) return org;
  await writeAs(org, async (client) => {
    for (const [roleKey, permission, scope] of rows) {
      await client.query(
        'INSERT INTO app.role_permissions (tenant_id, role_key, permission, scope) VALUES ($1, $2, $3, $4)',
        [org.tenantId, roleKey, permission, scope],
      );
    }
    await client.query('INSERT INTO app.authz_versions (tenant_id, version) VALUES ($1, 5)', [
      org.tenantId,
    ]);
  });
  return org;
}

/** role_key to { scope, seeded } for the picture permission in one tenant. */
async function pictureGrants(
  org: TenantWithEntity,
): Promise<Record<string, { scope: string; seeded: boolean }>> {
  const { rows } = await pool.query<{ role_key: string; scope: string; seeded: boolean }>(
    `SELECT role_key, scope, seeded FROM app.role_permissions
      WHERE tenant_id = $1 AND permission = $2 ORDER BY role_key`,
    [org.tenantId, PERMISSION],
  );
  return Object.fromEntries(
    rows.map((row) => [row.role_key, { scope: row.scope, seeded: row.seeded }]),
  );
}

async function authzVersion(org: TenantWithEntity): Promise<number | undefined> {
  const { rows } = await pool.query<{ version: string }>(
    'SELECT version FROM app.authz_versions WHERE tenant_id = $1',
    [org.tenantId],
  );
  return rows[0] === undefined ? undefined : Number(rows[0].version);
}

async function rowCount(): Promise<number> {
  const { rows } = await pool.query<{ n: string }>(
    'SELECT count(*) AS n FROM app.role_permissions',
  );
  return Number(rows[0]?.n);
}

/** Runs every statement of 0239 again as one transaction, the way the runner does. */
async function runAgain(): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const statement of sql0239) await client.query(statement);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

beforeAll(async () => {
  const journal = JSON.parse(
    await readFile(join(MIGRATIONS_FOLDER, 'meta/_journal.json'), 'utf8'),
  ) as Journal;
  const index = journal.entries.findIndex((entry) => entry.tag === TAG);
  expect(index, `${TAG} is in the journal`).toBeGreaterThan(0);

  folder = await mkdtemp(join(tmpdir(), 'bos-before-0239-'));
  await mkdir(join(folder, 'meta'));
  const before = journal.entries.slice(0, index);
  await writeFile(
    join(folder, 'meta/_journal.json'),
    JSON.stringify({ ...journal, entries: before }),
  );
  for (const entry of before) {
    await copyFile(join(MIGRATIONS_FOLDER, `${entry.tag}.sql`), join(folder, `${entry.tag}.sql`));
  }
  sql0239 = (await readFile(join(MIGRATIONS_FOLDER, `${TAG}.sql`), 'utf8')).split(
    '--> statement-breakpoint',
  );

  testDb = await createTestDatabase({ migrated: false });
  url = testDb.ownerUrl;
  pool = new Pool({ connectionString: url, max: 2 });
  await runMigrations(url, folder);

  const staff: Row = ['sales', 'quotation.read', 'own'];
  plain = await seedTenant([staff, ...PORTAL_ROWS]);
  partly = await seedTenant([staff, ...PORTAL_ROWS, ['customer_admin', PERMISSION, 'all']]);
  done = await seedTenant([
    staff,
    ...PORTAL_ROWS,
    ...PORTAL_ROWS.map(([role]): Row => [role, PERMISSION, 'own']),
  ]);
  empty = await seedTenant([]);
  for (const org of [plain, partly, done]) {
    versionsBefore.set(org.tenantId, (await authzVersion(org)) ?? 0);
  }

  // Extend the before folder through 0239 only: a later migration that grants rows to these tenants (0316 and the
  // other P7 grant migrations) would bump their authz versions again and move the counts.
  await writeFile(
    join(folder, 'meta/_journal.json'),
    JSON.stringify({ ...journal, entries: journal.entries.slice(0, index + 1) }),
  );
  await copyFile(join(MIGRATIONS_FOLDER, `${TAG}.sql`), join(folder, `${TAG}.sql`));
  await runMigrations(url, folder);
}, 180_000);

afterAll(async () => {
  await pool?.end();
  await testDb?.drop();
  if (folder !== undefined) await rm(folder, { recursive: true, force: true });
});

describe('0239 profile.avatar.write for the portal roles', () => {
  it('gives every portal role its own picture, seeded, and no staff role anything new', async () => {
    expect(await pictureGrants(plain)).toEqual({
      customer_admin: { scope: 'own', seeded: true },
      customer_user: { scope: 'own', seeded: true },
      vendor_user: { scope: 'own', seeded: true },
    });
  });

  it('writes the rows as system:migration-0239', async () => {
    const { rows } = await pool.query<{ role_key: string; actor_id: string }>(
      `SELECT after ->> 'role_key' AS role_key, actor_id FROM audit.audit_events
        WHERE tenant_id = $1 AND entity_type = 'role_permissions' AND action = 'role_permissions.insert'
          AND after ->> 'permission' = $2
        ORDER BY 1`,
      [plain.tenantId, PERMISSION],
    );
    expect(rows).toEqual([
      { role_key: 'customer_admin', actor_id: 'system:migration-0239' },
      { role_key: 'customer_user', actor_id: 'system:migration-0239' },
      { role_key: 'vendor_user', actor_id: 'system:migration-0239' },
    ]);
  });

  it('leaves a role that already holds the permission alone', async () => {
    expect(await pictureGrants(partly)).toEqual({
      customer_admin: { scope: 'all', seeded: false },
      customer_user: { scope: 'own', seeded: true },
      vendor_user: { scope: 'own', seeded: true },
    });
  });

  it('writes nothing for a tenant without rows, which runs on the code defaults', async () => {
    expect(await pictureGrants(empty)).toEqual({});
    expect(await authzVersion(empty)).toBeUndefined();
  });

  it('bumps the authz version once for each tenant that gained a row, and not for one that gained none', async () => {
    expect(await authzVersion(plain)).toBe(versionsBefore.get(plain.tenantId)! + 1);
    expect(await authzVersion(partly)).toBe(versionsBefore.get(partly.tenantId)! + 1);
    expect(await authzVersion(done)).toBe(versionsBefore.get(done.tenantId));
  });

  it('adds nothing and bumps nothing when it runs again', async () => {
    const rowsBefore = await rowCount();
    const versions = await Promise.all([plain, partly, done].map(authzVersion));
    await runAgain();
    await runAgain();
    expect(await rowCount()).toBe(rowsBefore);
    expect(await Promise.all([plain, partly, done].map(authzVersion))).toEqual(versions);
  });

  it('is not re-applied by the runner', async () => {
    const rowsBefore = await rowCount();
    await runMigrations(url, folder);
    expect(await rowCount()).toBe(rowsBefore);
  });
});
