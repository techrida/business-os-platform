// Integration test for migration 0316_platform_founder_permissions: the nine Platform P7 permissions at `all` for the
// Founder only, for a tenant that already holds role_permissions rows, as `seeded` rows written by
// system:migration-0316, with the authz version bumped once; a tenant still on the code defaults gets no row (a row
// there would strip every other role's defaults); a Founder row the tenant already holds is kept.
// Needs Docker: an unmigrated database of its own on the run's shared postgres:16-alpine. Run with:
//   pnpm --filter @bos/db exec vitest run src/platform-founder-permissions-migration.test.ts
import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { MIGRATIONS_FOLDER, runMigrations } from './migrate.js';
import { createTenantWithEntity, type TenantWithEntity } from './testing/fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

const TAG = '0316_platform_founder_permissions';
const PLATFORM_KEYS = [
  'audit.export',
  'integrations.webhooks.read',
  'integrations.webhooks.write',
  'integrations.webhooks.replay',
  'integrations.connections.read',
  'integrations.connections.write',
  'integrations.api_clients.read',
  'integrations.api_clients.write',
  'admin.alerts.write',
];

interface JournalEntry {
  idx: number;
  when: number;
  tag: string;
}

let testDb: TestDatabase;
let pool: Pool;
let url: string;
let folder: string;
let throughFolder: string | undefined;
let running: TenantWithEntity;
let customised: TenantWithEntity;
let onDefaults: TenantWithEntity;
let complete: TenantWithEntity;
const versionsBefore = new Map<string, number>();

async function seedRows(org: TenantWithEntity, rows: [string, string, string][]): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `SELECT set_config('bos.actor_kind', 'system', true),
              set_config('bos.actor_id', 'platform-founder-migration-test', true),
              set_config('bos.correlation_id', $1, true),
              set_config('bos.organization_id', $2, true)`,
      [randomUUID(), org.organizationId],
    );
    for (const [roleKey, permission, scope] of rows) {
      await client.query(
        'INSERT INTO app.role_permissions (tenant_id, role_key, permission, scope) VALUES ($1, $2, $3, $4)',
        [org.tenantId, roleKey, permission, scope],
      );
    }
    await client.query('INSERT INTO app.authz_versions (tenant_id, version) VALUES ($1, 5)', [
      org.tenantId,
    ]);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function grants(org: TenantWithEntity) {
  const { rows } = await pool.query<{
    role_key: string;
    permission: string;
    scope: string;
    seeded: boolean;
  }>(
    `SELECT role_key, permission, scope, seeded FROM app.role_permissions
      WHERE tenant_id = $1 AND permission = ANY($2) ORDER BY permission`,
    [org.tenantId, PLATFORM_KEYS],
  );
  return rows;
}

async function version(org: TenantWithEntity): Promise<number | undefined> {
  const { rows } = await pool.query<{ version: string }>(
    'SELECT version FROM app.authz_versions WHERE tenant_id = $1',
    [org.tenantId],
  );
  return rows[0] === undefined ? undefined : Number(rows[0].version);
}

beforeAll(async () => {
  testDb = await createTestDatabase({ migrated: false });
  url = testDb.ownerUrl;
  pool = new Pool({ connectionString: url, max: 2 });

  const journal = JSON.parse(
    await readFile(join(MIGRATIONS_FOLDER, 'meta/_journal.json'), 'utf8'),
  ) as { entries: JournalEntry[] };
  const index = journal.entries.findIndex((entry) => entry.tag === TAG);
  expect(index, `${TAG} is in the journal`).toBeGreaterThan(0);
  folder = await mkdtemp(join(tmpdir(), 'bos-before-0316-'));
  await mkdir(join(folder, 'meta'));
  const before = journal.entries.slice(0, index);
  await writeFile(
    join(folder, 'meta/_journal.json'),
    JSON.stringify({ ...journal, entries: before }),
  );
  for (const entry of before) {
    await copyFile(join(MIGRATIONS_FOLDER, `${entry.tag}.sql`), join(folder, `${entry.tag}.sql`));
  }
  await runMigrations(url, folder);

  running = await createTenantWithEntity(pool);
  await seedRows(running, [
    ['founder', 'memo.read', 'all'],
    ['management', 'memo.read', 'all'],
    ['finance', 'ar.read', 'all'],
  ]);
  customised = await createTenantWithEntity(pool);
  await seedRows(customised, [
    ['founder', 'audit.export', 'all'],
    ['management', 'memo.read', 'all'],
  ]);
  onDefaults = await createTenantWithEntity(pool);
  complete = await createTenantWithEntity(pool);
  await seedRows(
    complete,
    PLATFORM_KEYS.map((permission): [string, string, string] => ['founder', permission, 'all']),
  );
  for (const org of [running, customised, complete]) {
    versionsBefore.set(org.tenantId, (await version(org))!);
  }

  // Migrate only through 0316, so a later grant migration (0340, 0345, 0355, 0360) cannot move the counts.
  throughFolder = await mkdtemp(join(tmpdir(), 'bos-through-0316-'));
  await mkdir(join(throughFolder, 'meta'));
  const through = journal.entries.slice(0, index + 1);
  await writeFile(
    join(throughFolder, 'meta/_journal.json'),
    JSON.stringify({ ...journal, entries: through }),
  );
  for (const entry of through) {
    await copyFile(
      join(MIGRATIONS_FOLDER, `${entry.tag}.sql`),
      join(throughFolder, `${entry.tag}.sql`),
    );
  }
  await runMigrations(url, throughFolder);
}, 180_000);

afterAll(async () => {
  await pool?.end();
  await testDb?.drop();
  if (folder !== undefined) await rm(folder, { recursive: true, force: true });
  if (throughFolder !== undefined) await rm(throughFolder, { recursive: true, force: true });
});

const SORTED_KEYS = [...PLATFORM_KEYS].sort();

describe('0316 Platform Founder permissions', () => {
  it('gives the nine Platform keys to the Founder only, at all, seeded', async () => {
    expect(SORTED_KEYS).toEqual([
      'admin.alerts.write',
      'audit.export',
      'integrations.api_clients.read',
      'integrations.api_clients.write',
      'integrations.connections.read',
      'integrations.connections.write',
      'integrations.webhooks.read',
      'integrations.webhooks.replay',
      'integrations.webhooks.write',
    ]);
    expect(await grants(running)).toEqual(
      SORTED_KEYS.map((permission) => ({
        role_key: 'founder',
        permission,
        scope: 'all',
        seeded: true,
      })),
    );
  });

  it('records the rows as written by the migration and bumps the authz version once', async () => {
    const { rows } = await pool.query<{ actor_id: string; n: string }>(
      `SELECT actor_id, count(*) AS n FROM audit.audit_events
        WHERE tenant_id = $1 AND action = 'role_permissions.insert' AND after ->> 'permission' = ANY($2)
        GROUP BY actor_id`,
      [running.tenantId, PLATFORM_KEYS],
    );
    expect(rows).toEqual([{ actor_id: 'system:migration-0316', n: '9' }]);
    expect(await version(running)).toBe(versionsBefore.get(running.tenantId)! + 1);
  });

  it('keeps a Founder row the tenant already holds and adds the missing eight', async () => {
    expect(await grants(customised)).toEqual(
      SORTED_KEYS.map((permission) => ({
        role_key: 'founder',
        permission,
        scope: 'all',
        seeded: permission !== 'audit.export',
      })),
    );
    expect(await version(customised)).toBe(versionsBefore.get(customised.tenantId)! + 1);
  });

  it('adds nothing and leaves the authz version alone for a tenant whose Founder already holds all nine', async () => {
    expect(await grants(complete)).toEqual(
      SORTED_KEYS.map((permission) => ({
        role_key: 'founder',
        permission,
        scope: 'all',
        seeded: false,
      })),
    );
    expect(await version(complete)).toBe(versionsBefore.get(complete.tenantId));
  });

  it('writes nothing for a tenant still on the code defaults', async () => {
    const { rows } = await pool.query<{ n: string }>(
      'SELECT count(*) AS n FROM app.role_permissions WHERE tenant_id = $1',
      [onDefaults.tenantId],
    );
    expect(Number(rows[0]!.n)).toBe(0);
    expect(await version(onDefaults)).toBeUndefined();
  });

  it('is not re-applied by the runner', async () => {
    const v = await version(running);
    await runMigrations(url, throughFolder);
    expect(await grants(running)).toHaveLength(9);
    expect(await version(running)).toBe(v);
  });
});
