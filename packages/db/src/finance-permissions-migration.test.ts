// Integration test for migration 0345_finance_permissions (F00): every tenant that holds role_permissions rows gains
// exactly the Finance rows of the code defaults (Founder rows included), seeded; a role already holding a key is left
// alone; the payroll keys reach no role but the Founder, except own payslips; the authz cache version moves once,
// only where a row was added.
// Needs Docker: one unmigrated database of its own on the run's shared postgres:16-alpine. Run with:
//   pnpm --filter @bos/db exec vitest run src/finance-permissions-migration.test.ts
//
// Two temporary migration folders: `before` holds the journal up to the migration before 0345, `through` the journal
// up to and including 0345. The database is migrated with `before`, three tenants are set up, then the real runner
// applies `through`. Never the full folder: a later grant migration (0355, 0360) writes rows and versions too.
// The db package does not import @bos/contracts, so the 35 Finance keys are written here;
// tools/seed-zitadel/src/finance-migration-parity.test.ts compares 0345 with the code defaults.
import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { MIGRATIONS_FOLDER, runMigrations } from './migrate.js';
import { createTenantWithEntity, type TenantWithEntity } from './testing/fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

const TAG = '0345_finance_permissions';

const FINANCE_KEYS = [
  'gl.account.read',
  'gl.account.write',
  'gl.rules.write',
  'gl.journal.read',
  'gl.report.read',
  'gl.journal.prepare',
  'gl.books.manage',
  'gl.exception.resolve',
  'gl.books.open',
  'gl.period.close',
  'gl.period.post_soft_closed',
  'ap.read',
  'payables.payout.record',
  'payables.payout.confirm',
  'bank.read',
  'bank.entry.record',
  'bank.entry.confirm',
  'bank.statement.import',
  'bank.reconcile',
  'tax.register.read',
  'tax.return.prepare',
  'tax.return.file',
  'fx.revalue',
  'asset.read',
  'asset.write',
  'asset.depreciate',
  'payroll.config.write',
  'payroll.salary.read',
  'payroll.salary.write',
  'payroll.run.read',
  'payroll.run.prepare',
  'payroll.payslip.publish',
  'payroll.payslip.read',
  'payroll.report.read',
  'payroll.payout.read',
];

interface JournalEntry {
  idx: number;
  when: number;
  tag: string;
}

interface Journal {
  entries: JournalEntry[];
}

type Row = [roleKey: string, permission: string, scope: string];

const BASE_ROWS: Row[] = [
  ['founder', 'admin.users.read', 'all'],
  ['finance', 'invoice.read', 'all'],
  ['sales', 'quotation.read', 'own'],
];

let testDb: TestDatabase;
let pool: Pool;
let url: string;
let before: string;
let through: string;
let sql0345: string[];

/** Holds a few rows, none of them a Finance key. */
let plain: TenantWithEntity;
/** finance already holds bank.read, at a scope 0345 would not write. */
let partly: TenantWithEntity;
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
              set_config('bos.actor_id', 'finance-permissions-migration-test', true),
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

interface GrantRow {
  role_key: string;
  permission: string;
  scope: string;
  seeded: boolean;
}

/** The Finance rows of one tenant. */
async function financeRows(org: TenantWithEntity): Promise<GrantRow[]> {
  const { rows } = await pool.query<GrantRow>(
    `SELECT role_key, permission, scope, seeded FROM app.role_permissions
      WHERE tenant_id = $1 AND permission = ANY($2::text[]) ORDER BY role_key, permission`,
    [org.tenantId, FINANCE_KEYS],
  );
  return rows;
}

function countByRole(rows: readonly GrantRow[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const row of rows) counts[row.role_key] = (counts[row.role_key] ?? 0) + 1;
  return counts;
}

async function authzVersion(org: TenantWithEntity): Promise<number | undefined> {
  const { rows } = await pool.query<{ version: string }>(
    'SELECT version FROM app.authz_versions WHERE tenant_id = $1',
    [org.tenantId],
  );
  return rows[0] === undefined ? undefined : Number(rows[0].version);
}

/** Rows whose permission is a Finance key, across every tenant. */
async function financeRowCount(): Promise<number> {
  const { rows } = await pool.query<{ n: string }>(
    'SELECT count(*) AS n FROM app.role_permissions WHERE permission = ANY($1::text[])',
    [FINANCE_KEYS],
  );
  return Number(rows[0]?.n);
}

/** Runs every statement of 0345 again as one transaction, the way the runner does. */
async function runAgain(): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const statement of sql0345) await client.query(statement);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

/** A temporary migration folder holding the given journal entries and their files. */
async function migrationFolder(
  prefix: string,
  journal: Journal,
  entries: JournalEntry[],
): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  await mkdir(join(dir, 'meta'));
  await writeFile(join(dir, 'meta/_journal.json'), JSON.stringify({ ...journal, entries }));
  for (const entry of entries) {
    await copyFile(join(MIGRATIONS_FOLDER, `${entry.tag}.sql`), join(dir, `${entry.tag}.sql`));
  }
  return dir;
}

beforeAll(async () => {
  const journal = JSON.parse(
    await readFile(join(MIGRATIONS_FOLDER, 'meta/_journal.json'), 'utf8'),
  ) as Journal;
  const index = journal.entries.findIndex((entry) => entry.tag === TAG);
  expect(index, `${TAG} is in the journal`).toBeGreaterThan(0);

  before = await migrationFolder('bos-before-0345-', journal, journal.entries.slice(0, index));
  through = await migrationFolder(
    'bos-through-0345-',
    journal,
    journal.entries.slice(0, index + 1),
  );
  sql0345 = (await readFile(join(MIGRATIONS_FOLDER, `${TAG}.sql`), 'utf8')).split(
    '--> statement-breakpoint',
  );

  testDb = await createTestDatabase({ migrated: false });
  url = testDb.ownerUrl;
  pool = new Pool({ connectionString: url, max: 2 });
  await runMigrations(url, before);

  plain = await seedTenant(BASE_ROWS);
  partly = await seedTenant([...BASE_ROWS, ['finance', 'bank.read', 'department']]);
  empty = await seedTenant([]);
  for (const org of [plain, partly]) {
    versionsBefore.set(org.tenantId, (await authzVersion(org)) ?? 0);
  }

  await runMigrations(url, through);
}, 180_000);

afterAll(async () => {
  await pool?.end();
  await testDb?.drop();
  for (const dir of [before, through]) {
    if (dir !== undefined) await rm(dir, { recursive: true, force: true });
  }
});

describe('0345 Finance permissions for existing tenants', () => {
  it('gives a tenant with rows exactly the Finance rows of the code defaults, seeded', async () => {
    const rows = await financeRows(plain);
    expect(countByRole(rows)).toEqual({
      founder: 35,
      finance: 26,
      accountant: 17,
      management: 5,
      operations_head: 2,
      sales: 1,
      marketing: 1,
      pmo: 1,
      procurement: 1,
      warehouse: 1,
      operations_officer: 1,
      hr: 1,
    });
    expect(rows).toHaveLength(92);
    expect(rows.every((row) => row.seeded)).toBe(true);
    expect(rows.find((row) => row.role_key === 'hr')).toEqual({
      role_key: 'hr',
      permission: 'payroll.payslip.read',
      scope: 'own',
      seeded: true,
    });
  });

  it('gives no payroll key to any role but the Founder, except own payslips', async () => {
    const rows = await financeRows(plain);
    expect(
      rows.filter(
        (row) =>
          row.role_key !== 'founder' &&
          row.permission.startsWith('payroll.') &&
          row.permission !== 'payroll.payslip.read',
      ),
    ).toEqual([]);
  });

  it('writes the rows as system:migration-0345', async () => {
    const { rows } = await pool.query<{ actor_id: string }>(
      `SELECT actor_id FROM audit.audit_events
        WHERE tenant_id = $1 AND entity_type = 'role_permissions' AND action = 'role_permissions.insert'
          AND after ->> 'permission' = ANY($2::text[])`,
      [plain.tenantId, FINANCE_KEYS],
    );
    expect(rows).toHaveLength(92);
    expect(rows.every((row) => row.actor_id === 'system:migration-0345')).toBe(true);
  });

  it('leaves a role that already holds a key alone', async () => {
    const rows = await financeRows(partly);
    expect(
      rows.find((row) => row.role_key === 'finance' && row.permission === 'bank.read'),
    ).toEqual({ role_key: 'finance', permission: 'bank.read', scope: 'department', seeded: false });
    expect(rows.filter((row) => row.seeded)).toHaveLength(91);
    expect(rows).toHaveLength(92);
  });

  it('writes nothing for a tenant without rows', async () => {
    expect(await financeRows(empty)).toEqual([]);
    expect(await authzVersion(empty)).toBeUndefined();
  });

  it('bumps the authz version once for each tenant that gained a row', async () => {
    expect(await authzVersion(plain)).toBe(versionsBefore.get(plain.tenantId)! + 1);
    expect(await authzVersion(partly)).toBe(versionsBefore.get(partly.tenantId)! + 1);
  });

  it('adds nothing and bumps nothing when it runs again', async () => {
    const rowsBefore = await financeRowCount();
    const versions = await Promise.all([plain, partly].map(authzVersion));
    await runAgain();
    await runAgain();
    expect(await financeRowCount()).toBe(rowsBefore);
    expect(await Promise.all([plain, partly].map(authzVersion))).toEqual(versions);
  });

  it('is not re-applied by the runner', async () => {
    const rowsBefore = await financeRowCount();
    await runMigrations(url, through);
    expect(await financeRowCount()).toBe(rowsBefore);
  });
});
