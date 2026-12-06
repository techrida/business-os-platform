// Integration test for migration 0360_supply_permissions (P7 S00): the default grants of the 17 Supply permission keys
// for every role, Founder included, in every tenant that holds role_permissions rows, seeded at scope all, a role already
// holding a key left alone, and the authz cache version bumped once where a row was added.
// Needs Docker: one unmigrated database of its own on the run's shared postgres:16-alpine. Run with:
//   pnpm --filter @bos/db exec vitest run src/supply-permissions-migration.test.ts
//
// The database is migrated up to the migration before 0360, three tenants are given rows (or none), then the real
// runner applies 0360 and nothing after it. Writes set the bos.* audit settings the triggers demand.
import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { MIGRATIONS_FOLDER, runMigrations } from './migrate.js';
import { createTenantWithEntity, type TenantWithEntity } from './testing/fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

const TAG = '0360_supply_permissions';

interface JournalEntry {
  idx: number;
  when: number;
  tag: string;
}

interface Journal {
  entries: JournalEntry[];
}

type Row = [roleKey: string, permission: string, scope: string];

/** The Supply keys each role holds after 0360 (names/supply/keys.md 1.2; the Founder holds all 17). */
const ROLE_SUPPLY_GRANTS: Readonly<Record<string, readonly string[]>> = {
  founder: [
    'catalogue.read',
    'catalogue.write',
    'catalogue.price.write',
    'inventory.stock.read',
    'inventory.cost.read',
    'inventory.warehouse.manage',
    'inventory.stock.move',
    'inventory.delivery.prepare',
    'inventory.delivery.dispatch',
    'inventory.delivery.acknowledge',
    'inventory.return.manage',
    'inventory.adjustment.request',
    'inventory.count.manage',
    'inventory.count.enter',
    'inventory.reorder.manage',
    'inventory.report.read',
    'procurement.report.read',
  ],
  management: [
    'catalogue.read',
    'catalogue.price.write',
    'inventory.stock.read',
    'inventory.cost.read',
    'inventory.report.read',
    'procurement.report.read',
  ],
  finance: [
    'catalogue.read',
    'catalogue.write',
    'catalogue.price.write',
    'inventory.stock.read',
    'inventory.cost.read',
    'inventory.report.read',
    'procurement.report.read',
  ],
  accountant: [
    'catalogue.read',
    'catalogue.write',
    'inventory.stock.read',
    'inventory.cost.read',
    'inventory.adjustment.request',
    'inventory.count.manage',
    'inventory.report.read',
    'procurement.report.read',
  ],
  sales: ['catalogue.read', 'inventory.stock.read', 'inventory.return.manage'],
  marketing: ['catalogue.read'],
  pmo: [
    'catalogue.read',
    'inventory.stock.read',
    'inventory.delivery.prepare',
    'inventory.delivery.acknowledge',
    'inventory.return.manage',
  ],
  operations_head: [
    'catalogue.read',
    'inventory.stock.read',
    'inventory.cost.read',
    'inventory.warehouse.manage',
    'inventory.count.manage',
    'inventory.report.read',
    'procurement.report.read',
  ],
  procurement: [
    'catalogue.read',
    'catalogue.write',
    'inventory.stock.read',
    'inventory.return.manage',
    'inventory.reorder.manage',
    'inventory.report.read',
    'procurement.report.read',
  ],
  warehouse: [
    'catalogue.read',
    'inventory.stock.read',
    'inventory.stock.move',
    'inventory.delivery.prepare',
    'inventory.delivery.dispatch',
    'inventory.delivery.acknowledge',
    'inventory.count.enter',
    'inventory.reorder.manage',
    'inventory.report.read',
  ],
  operations_officer: ['catalogue.read', 'inventory.stock.read', 'inventory.delivery.prepare'],
  hr: ['catalogue.read'],
};

const SUPPLY_KEYS: readonly string[] = ROLE_SUPPLY_GRANTS.founder ?? [];

/** The 74 role:permission pairs 0360 writes. */
const EXPECTED_PAIRS: readonly string[] = Object.entries(ROLE_SUPPLY_GRANTS)
  .flatMap(([role, keys]) => keys.map((key) => `${role}:${key}`))
  .sort();

let testDb: TestDatabase;
let pool: Pool;
let url: string;
let folder: string;
let sql0360: string[];

/** Holds one Founder row and no Supply key. */
let plain: TenantWithEntity;
/** The warehouse role already holds inventory.stock.move, at a scope 0360 would not write. */
let partly: TenantWithEntity;
/** No rows at all: runs on the code defaults. */
let empty: TenantWithEntity;
const versionsBefore = new Map<string, number | undefined>();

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
              set_config('bos.actor_id', 'supply-permissions-migration-test', true),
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

/** role:permission to { scope, seeded } for the Supply keys in one tenant. */
async function supplyGrants(
  org: TenantWithEntity,
): Promise<Map<string, { scope: string; seeded: boolean }>> {
  const { rows } = await pool.query<{
    role_key: string;
    permission: string;
    scope: string;
    seeded: boolean;
  }>(
    `SELECT role_key, permission, scope, seeded FROM app.role_permissions
      WHERE tenant_id = $1 AND permission = ANY($2::text[]) ORDER BY role_key, permission`,
    [org.tenantId, SUPPLY_KEYS],
  );
  return new Map(
    rows.map((row) => [
      `${row.role_key}:${row.permission}`,
      { scope: row.scope, seeded: row.seeded },
    ]),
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

/** Runs every statement of 0360 again as one transaction, the way the runner does. */
async function runAgain(): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const statement of sql0360) await client.query(statement);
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

  folder = await mkdtemp(join(tmpdir(), 'bos-before-0360-'));
  await mkdir(join(folder, 'meta'));
  const before = journal.entries.slice(0, index);
  await writeFile(
    join(folder, 'meta/_journal.json'),
    JSON.stringify({ ...journal, entries: before }),
  );
  for (const entry of before) {
    await copyFile(join(MIGRATIONS_FOLDER, `${entry.tag}.sql`), join(folder, `${entry.tag}.sql`));
  }
  sql0360 = (await readFile(join(MIGRATIONS_FOLDER, `${TAG}.sql`), 'utf8')).split(
    '--> statement-breakpoint',
  );

  testDb = await createTestDatabase({ migrated: false });
  url = testDb.ownerUrl;
  pool = new Pool({ connectionString: url, max: 2 });
  await runMigrations(url, folder);

  const founder: Row = ['founder', 'admin.users.invite', 'all'];
  plain = await seedTenant([founder]);
  partly = await seedTenant([founder, ['warehouse', 'inventory.stock.move', 'own']]);
  empty = await seedTenant([]);
  for (const org of [plain, partly, empty]) {
    versionsBefore.set(org.tenantId, await authzVersion(org));
  }

  // Extend the before folder through 0360 only: a later migration that grants rows to these tenants would bump their
  // authz versions again and move the counts. Never MIGRATIONS_FOLDER here.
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

describe('0360 default grants of the Supply permissions', () => {
  it('gives every role its Supply grants, seeded, at all', async () => {
    const grants = await supplyGrants(plain);
    expect([...grants.keys()].sort()).toEqual(EXPECTED_PAIRS);
    expect(grants.size).toBe(74);
    for (const [pair, grant] of grants) expect(grant, pair).toEqual({ scope: 'all', seeded: true });
  });

  it('writes the rows as system:migration-0360', async () => {
    const { rows } = await pool.query<{ actor_id: string; n: string }>(
      `SELECT actor_id, count(*) AS n FROM audit.audit_events
        WHERE tenant_id = $1 AND entity_type = 'role_permissions' AND action = 'role_permissions.insert'
          AND after ->> 'permission' = ANY($2::text[])
        GROUP BY actor_id`,
      [plain.tenantId, SUPPLY_KEYS],
    );
    expect(rows).toEqual([{ actor_id: 'system:migration-0360', n: '74' }]);
  });

  it('leaves a role that already holds a key alone', async () => {
    const grants = await supplyGrants(partly);
    expect(grants.get('warehouse:inventory.stock.move')).toEqual({ scope: 'own', seeded: false });
    const others = [...grants.entries()].filter(
      ([pair]) => pair !== 'warehouse:inventory.stock.move',
    );
    expect(others).toHaveLength(73);
    for (const [pair, grant] of others) expect(grant, pair).toEqual({ scope: 'all', seeded: true });
  });

  it('writes nothing for a tenant without rows', async () => {
    const { rows } = await pool.query<{ n: string }>(
      'SELECT count(*) AS n FROM app.role_permissions WHERE tenant_id = $1',
      [empty.tenantId],
    );
    expect(Number(rows[0]?.n)).toBe(0);
  });

  it('bumps the authz version once for each tenant that gained rows', async () => {
    expect(await authzVersion(plain)).toBe(versionsBefore.get(plain.tenantId)! + 1);
    expect(await authzVersion(partly)).toBe(versionsBefore.get(partly.tenantId)! + 1);
    expect(await authzVersion(empty)).toBe(versionsBefore.get(empty.tenantId));
  });

  it('adds nothing and bumps nothing when run again; the runner does not re-apply it', async () => {
    const rowsBefore = await rowCount();
    const versions = await Promise.all([plain, partly, empty].map(authzVersion));
    await runAgain();
    await runAgain();
    await runMigrations(url, folder);
    expect(await rowCount()).toBe(rowsBefore);
    expect(await Promise.all([plain, partly, empty].map(authzVersion))).toEqual(versions);
  });
});
