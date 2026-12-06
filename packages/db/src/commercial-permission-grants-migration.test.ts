// Integration test for migration 0340_commercial_permission_grants (C00): Commercial's 15 P7 permissions for the
// existing roles of every tenant that holds role_permissions rows (the Founder's 15 among them, R-01), seeded, a role
// already holding a permission left alone, and the authz cache version bumped only where a row was added.
// Needs Docker: one unmigrated database of its own on the run's shared postgres:16-alpine. Run with:
//   pnpm --filter @bos/db exec vitest run src/commercial-permission-grants-migration.test.ts
//
// The database is migrated up to the migration before 0340, four tenants are given rows, then the real runner
// applies a folder that ends at 0340, so a later grant migration cannot move the counts. Writes set the bos.* audit
// settings the triggers demand.
import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { MIGRATIONS_FOLDER, runMigrations } from './migrate.js';
import { createTenantWithEntity, type TenantWithEntity } from './testing/fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

const TAG = '0340_commercial_permission_grants';

interface JournalEntry {
  idx: number;
  when: number;
  tag: string;
}

interface Journal {
  entries: JournalEntry[];
}

type Row = [roleKey: string, permission: string, scope: string];

const COMMERCIAL_PERMISSIONS = [
  'comments.moderate',
  'reports.commercial.read',
  'reports.export',
  'templates.manage',
  'contract.read',
  'contract.draft',
  'contract.submit',
  'contract.send',
  'contract.sign',
  'contract.terminate',
  'portal.contract.read',
  'portal.contract.sign',
  'project.billing_rates.manage',
  'receivables.hold.manage',
  'receivables.reminder.send',
];

/** The 49 rows of 0340: the Founder's 15 at all, then the 34 of the other roles (names/commercial/keys.md section 1). */
const EXPECTED: Row[] = [
  ['founder', 'comments.moderate', 'all'],
  ['founder', 'reports.commercial.read', 'all'],
  ['founder', 'reports.export', 'all'],
  ['founder', 'templates.manage', 'all'],
  ['founder', 'contract.read', 'all'],
  ['founder', 'contract.draft', 'all'],
  ['founder', 'contract.submit', 'all'],
  ['founder', 'contract.send', 'all'],
  ['founder', 'contract.sign', 'all'],
  ['founder', 'contract.terminate', 'all'],
  ['founder', 'portal.contract.read', 'all'],
  ['founder', 'portal.contract.sign', 'all'],
  ['founder', 'project.billing_rates.manage', 'all'],
  ['founder', 'receivables.hold.manage', 'all'],
  ['founder', 'receivables.reminder.send', 'all'],
  ['management', 'comments.moderate', 'all'],
  ['management', 'reports.commercial.read', 'all'],
  ['management', 'reports.export', 'all'],
  ['management', 'contract.read', 'all'],
  ['management', 'contract.draft', 'all'],
  ['management', 'contract.submit', 'all'],
  ['management', 'contract.send', 'all'],
  ['management', 'contract.sign', 'all'],
  ['management', 'contract.terminate', 'all'],
  ['management', 'project.billing_rates.manage', 'all'],
  ['finance', 'reports.commercial.read', 'all'],
  ['finance', 'reports.export', 'all'],
  ['finance', 'contract.read', 'all'],
  ['finance', 'project.billing_rates.manage', 'all'],
  ['finance', 'receivables.hold.manage', 'all'],
  ['finance', 'receivables.reminder.send', 'all'],
  ['accountant', 'reports.commercial.read', 'all'],
  ['accountant', 'contract.read', 'all'],
  ['accountant', 'receivables.hold.manage', 'all'],
  ['accountant', 'receivables.reminder.send', 'all'],
  ['sales', 'reports.commercial.read', 'own'],
  ['sales', 'contract.read', 'own'],
  ['sales', 'contract.draft', 'own'],
  ['sales', 'contract.submit', 'own'],
  ['sales', 'contract.send', 'own'],
  ['marketing', 'reports.commercial.read', 'own'],
  ['pmo', 'contract.read', 'all'],
  ['pmo', 'contract.draft', 'all'],
  ['pmo', 'contract.submit', 'all'],
  ['pmo', 'contract.send', 'all'],
  ['operations_head', 'contract.read', 'all'],
  ['customer_user', 'portal.contract.read', 'customer_org'],
  ['customer_admin', 'portal.contract.read', 'customer_org'],
  ['customer_admin', 'portal.contract.sign', 'customer_org'],
];

const BASE_ROWS: Row[] = [
  ['sales', 'quotation.read', 'own'],
  ['customer_user', 'portal.quotation.read', 'customer_org'],
  ['customer_admin', 'portal.users.manage', 'customer_org'],
];

let testDb: TestDatabase;
let pool: Pool;
let url: string;
let before: string;
let through: string;
let sql0340: string[];

/** Holds grant rows, none of the 15 Commercial keys. */
let plain: TenantWithEntity;
/** Sales and Management already hold a Commercial key, at scopes 0340 would not write. */
let partly: TenantWithEntity;
/** Already holds all 49 rows. */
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
              set_config('bos.actor_id', 'commercial-grants-migration-test', true),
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

/** `role_key|permission|scope|seeded` for the 15 Commercial keys in one tenant, sorted. */
async function commercialGrants(org: TenantWithEntity): Promise<string[]> {
  const { rows } = await pool.query<{
    role_key: string;
    permission: string;
    scope: string;
    seeded: boolean;
  }>(
    `SELECT role_key, permission, scope, seeded FROM app.role_permissions
      WHERE tenant_id = $1 AND permission = ANY($2::text[])`,
    [org.tenantId, COMMERCIAL_PERMISSIONS],
  );
  return rows.map((row) => `${row.role_key}|${row.permission}|${row.scope}|${row.seeded}`).sort();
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

/** Runs every statement of 0340 again as one transaction, the way the runner does. */
async function runAgain(): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const statement of sql0340) await client.query(statement);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

/** A migrations folder holding the journal entries `entries` and their files. */
async function folderOf(
  prefix: string,
  journal: Journal,
  entries: JournalEntry[],
): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), prefix));
  await mkdir(join(folder, 'meta'));
  await writeFile(join(folder, 'meta/_journal.json'), JSON.stringify({ ...journal, entries }));
  for (const entry of entries) {
    await copyFile(join(MIGRATIONS_FOLDER, `${entry.tag}.sql`), join(folder, `${entry.tag}.sql`));
  }
  return folder;
}

beforeAll(async () => {
  const journal = JSON.parse(
    await readFile(join(MIGRATIONS_FOLDER, 'meta/_journal.json'), 'utf8'),
  ) as Journal;
  const index = journal.entries.findIndex((entry) => entry.tag === TAG);
  expect(index, `${TAG} is in the journal`).toBeGreaterThan(0);

  before = await folderOf('bos-before-0340-', journal, journal.entries.slice(0, index));
  // Ends at 0340: the other P7 grant migrations after it (0345, 0355, 0360) would bump the versions again.
  through = await folderOf('bos-through-0340-', journal, journal.entries.slice(0, index + 1));
  sql0340 = (await readFile(join(MIGRATIONS_FOLDER, `${TAG}.sql`), 'utf8')).split(
    '--> statement-breakpoint',
  );

  testDb = await createTestDatabase({ migrated: false });
  url = testDb.ownerUrl;
  pool = new Pool({ connectionString: url, max: 2 });
  await runMigrations(url, before);

  plain = await seedTenant(BASE_ROWS);
  partly = await seedTenant([
    ...BASE_ROWS,
    ['sales', 'contract.read', 'all'],
    ['management', 'contract.sign', 'own'],
  ]);
  done = await seedTenant([...BASE_ROWS, ...EXPECTED]);
  empty = await seedTenant([]);
  for (const org of [plain, partly, done]) {
    versionsBefore.set(org.tenantId, (await authzVersion(org)) ?? 0);
  }

  await runMigrations(url, through);
}, 180_000);

afterAll(async () => {
  await pool?.end();
  await testDb?.drop();
  for (const folder of [before, through]) {
    if (folder !== undefined) await rm(folder, { recursive: true, force: true });
  }
});

describe('0340 Commercial permission grants', () => {
  it('gives the 49 grant rows to a tenant that holds rows, the Founder all 15 at all, seeded', async () => {
    const grants = await commercialGrants(plain);
    expect(grants).toEqual(
      EXPECTED.map(([role, permission, scope]) => `${role}|${permission}|${scope}|true`).sort(),
    );
    expect(grants.filter((grant) => grant.startsWith('founder|'))).toEqual(
      [...COMMERCIAL_PERMISSIONS].sort().map((permission) => `founder|${permission}|all|true`),
    );
  });

  it('writes the rows as system:migration-0340', async () => {
    const { rows } = await pool.query<{ actor_id: string }>(
      `SELECT actor_id FROM audit.audit_events
        WHERE tenant_id = $1 AND entity_type = 'role_permissions' AND action = 'role_permissions.insert'
          AND after ->> 'permission' = ANY($2::text[])`,
      [plain.tenantId, COMMERCIAL_PERMISSIONS],
    );
    expect(rows).toHaveLength(49);
    expect(new Set(rows.map((row) => row.actor_id))).toEqual(new Set(['system:migration-0340']));
  });

  it('leaves a role that already holds a permission alone, whatever its scope', async () => {
    const grants = await commercialGrants(partly);
    expect(grants).toContain('sales|contract.read|all|false');
    expect(grants).toContain('management|contract.sign|own|false');
    const written = grants.filter((grant) => grant.endsWith('|true'));
    expect(written).toHaveLength(47);
    expect(written.filter((grant) => grant.startsWith('founder|'))).toHaveLength(15);
  });

  it('writes nothing for a tenant without rows, which keeps the code defaults', async () => {
    expect(await commercialGrants(empty)).toEqual([]);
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
    await runMigrations(url, through);
    expect(await rowCount()).toBe(rowsBefore);
  });
});
