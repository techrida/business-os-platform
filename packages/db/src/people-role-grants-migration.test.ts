// Integration test for migration 0355_people_role_grants (P7, H01): the People self-service rows for every staff role,
// the hr role's staff base, self-service and setup rows, and the Founder's 39 People rows at all, for every tenant that
// holds role_permissions rows; seeded, a held row kept whatever its scope, no sensitive People key at all for any role
// but founder, and the authz cache version bumped only where a row was added.
// Needs Docker: one unmigrated database of its own on the run's shared postgres:16-alpine. Run with:
//   pnpm --filter @bos/db exec vitest run src/people-role-grants-migration.test.ts
//
// The database is migrated up to the migration before 0355, four tenants are given rows, then the real runner
// applies 0355 and nothing after it (a later grant migration, S00's 0360, would move the counts). Writes set the
// bos.* audit settings the triggers demand.
import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { MIGRATIONS_FOLDER, runMigrations } from './migrate.js';
import { createTenantWithEntity, type TenantWithEntity } from './testing/fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

const TAG = '0355_people_role_grants';

interface JournalEntry {
  idx: number;
  when: number;
  tag: string;
}

interface Journal {
  entries: JournalEntry[];
}

type Row = [roleKey: string, permission: string, scope: string];

const PEOPLE_PERMISSIONS = [
  'employee.directory.read',
  'employee.read',
  'employee.write',
  'employee.personal.read',
  'employee.personal.write',
  'employee.identifier.read',
  'employee.bank.read',
  'employee.bank.write',
  'employee.document.read',
  'employee.document.restricted.read',
  'employee.document.write',
  'people.structure.manage',
  'calendar.read',
  'calendar.manage',
  'leave.read',
  'leave.sensitive.read',
  'leave.request',
  'leave.balance.adjust',
  'leave.config.manage',
  'expense.read',
  'expense.claim',
  'expense.config.manage',
  'expense.advance.recover',
  'attendance.read',
  'attendance.checkin',
  'attendance.correct',
  'attendance.location.read',
  'attendance.raw.read',
  'attendance.import',
  'attendance.config.manage',
  'attendance.period.lock',
  'performance.read',
  'performance.respond',
  'performance.manage',
  'payroll_input.read',
  'payroll_input.prepare',
  'payroll_input.lock',
  'payroll_input.manual.approve',
  'people.retention.manage',
];

const SENSITIVE_PERMISSIONS = [
  'employee.read',
  'employee.write',
  'employee.personal.read',
  'employee.personal.write',
  'employee.identifier.read',
  'employee.bank.read',
  'employee.bank.write',
  'employee.document.read',
  'employee.document.restricted.read',
  'employee.document.write',
  'people.structure.manage',
  'leave.read',
  'leave.sensitive.read',
  'leave.request',
  'leave.balance.adjust',
  'expense.read',
  'expense.advance.recover',
  'attendance.read',
  'attendance.correct',
  'attendance.location.read',
  'attendance.raw.read',
  'attendance.import',
  'attendance.period.lock',
  'performance.read',
  'performance.manage',
  'payroll_input.read',
  'payroll_input.prepare',
  'payroll_input.lock',
  'payroll_input.manual.approve',
  'people.retention.manage',
];

const PLAIN_ROWS: Row[] = [
  ['founder', 'audit.read', 'all'],
  ['sales', 'memo.read', 'own'],
];

let testDb: TestDatabase;
let pool: Pool;
let url: string;
let folder: string;
let sql0355: string[];
/** The 261 VALUES rows of 0355, parsed from the file. */
let DONE_ROWS: Row[];

/** Holds two rows, none of them a People row. */
let plain: TenantWithEntity;
/** hr already holds leave.read, at a scope 0355 would not write, not seeded. */
let partly: TenantWithEntity;
/** Already holds every row 0355 writes. */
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
              set_config('bos.actor_id', 'people-role-grants-migration-test', true),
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

/** role_key to its number of People rows (and hr rows) in one tenant, and whether every one is seeded. */
async function peopleRowCounts(
  org: TenantWithEntity,
): Promise<{ counts: Record<string, number>; allSeeded: boolean }> {
  const { rows } = await pool.query<{ role_key: string; n: string; seeded: boolean }>(
    `SELECT role_key, count(*) AS n, bool_and(seeded) AS seeded FROM app.role_permissions
      WHERE tenant_id = $1 AND (permission = ANY($2) OR role_key = 'hr')
      GROUP BY role_key ORDER BY role_key`,
    [org.tenantId, PEOPLE_PERMISSIONS],
  );
  return {
    counts: Object.fromEntries(rows.map((row) => [row.role_key, Number(row.n)])),
    allSeeded: rows.every((row) => row.seeded),
  };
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

/** Runs every statement of 0355 again as one transaction, the way the runner does. */
async function runAgain(): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const statement of sql0355) await client.query(statement);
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

  folder = await mkdtemp(join(tmpdir(), 'bos-before-0355-'));
  await mkdir(join(folder, 'meta'));
  const before = journal.entries.slice(0, index);
  await writeFile(
    join(folder, 'meta/_journal.json'),
    JSON.stringify({ ...journal, entries: before }),
  );
  for (const entry of before) {
    await copyFile(join(MIGRATIONS_FOLDER, `${entry.tag}.sql`), join(folder, `${entry.tag}.sql`));
  }
  const text = await readFile(join(MIGRATIONS_FOLDER, `${TAG}.sql`), 'utf8');
  sql0355 = text.split('--> statement-breakpoint');
  DONE_ROWS = [...text.matchAll(/^\s*\('(\w+)', '([\w.]+)', '(\w+)'\),?$/gm)].map((m): Row => [
    m[1] ?? '',
    m[2] ?? '',
    m[3] ?? '',
  ]);
  expect(DONE_ROWS).toHaveLength(261);

  testDb = await createTestDatabase({ migrated: false });
  url = testDb.ownerUrl;
  pool = new Pool({ connectionString: url, max: 2 });
  await runMigrations(url, folder);

  plain = await seedTenant(PLAIN_ROWS);
  partly = await seedTenant([...PLAIN_ROWS, ['hr', 'leave.read', 'all']]);
  // Seeded directly with the rows parsed from 0355, never by running its statements: they loop over every tenant.
  done = await seedTenant([...PLAIN_ROWS, ...DONE_ROWS]);
  empty = await seedTenant([]);
  for (const org of [plain, partly, done]) {
    versionsBefore.set(org.tenantId, (await authzVersion(org)) ?? 0);
  }

  // Extend the before folder through 0355 only: a later migration that grants rows to these tenants (S00's 0360 and
  // the other P7 grant migrations) would bump their authz versions again and move the counts.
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

describe('0355 People role grants', () => {
  it('writes 261 seeded rows per tenant with rows, by role', async () => {
    expect(await peopleRowCounts(plain)).toEqual({
      counts: {
        accountant: 19,
        finance: 21,
        founder: 39,
        hr: 29,
        management: 19,
        marketing: 19,
        operations_head: 20,
        operations_officer: 19,
        pmo: 19,
        procurement: 19,
        sales: 19,
        warehouse: 19,
      },
      allSeeded: true,
    });
  });

  it('writes the rows as system:migration-0355', async () => {
    const { rows } = await pool.query<{ actor_id: string; n: string }>(
      `SELECT actor_id, count(*) AS n FROM audit.audit_events
        WHERE tenant_id = $1 AND entity_type = 'role_permissions' AND action = 'role_permissions.insert'
          AND (after ->> 'permission' = ANY($2) OR after ->> 'role_key' = 'hr')
        GROUP BY actor_id`,
      [plain.tenantId, PEOPLE_PERMISSIONS],
    );
    expect(rows).toEqual([{ actor_id: 'system:migration-0355', n: '261' }]);
  });

  it('keeps a row the tenant already holds', async () => {
    const { rows } = await pool.query<{ scope: string; seeded: boolean }>(
      `SELECT scope, seeded FROM app.role_permissions
        WHERE tenant_id = $1 AND role_key = 'hr' AND permission = 'leave.read'`,
      [partly.tenantId],
    );
    expect(rows).toEqual([{ scope: 'all', seeded: false }]);
    expect((await peopleRowCounts(partly)).counts.hr).toBe(29);
  });

  it('writes nothing for a tenant without rows', async () => {
    expect((await peopleRowCounts(empty)).counts).toEqual({});
    expect(await authzVersion(empty)).toBeUndefined();
  });

  it('gives no sensitive People key at all to any role but founder in a fresh tenant', async () => {
    const { rows } = await pool.query<{ role_key: string; permission: string }>(
      `SELECT role_key, permission FROM app.role_permissions
        WHERE tenant_id = $1 AND scope = 'all' AND role_key <> 'founder' AND permission = ANY($2)`,
      [plain.tenantId, SENSITIVE_PERMISSIONS],
    );
    expect(rows).toEqual([]);
    const portal = await pool.query(
      `SELECT 1 FROM app.role_permissions
        WHERE tenant_id = $1 AND role_key IN ('customer_user', 'vendor_user', 'customer_admin')`,
      [plain.tenantId],
    );
    expect(portal.rowCount).toBe(0);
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
