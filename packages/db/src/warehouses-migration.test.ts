// Integration test for migration 0720_warehouses (unit S21): every legal entity that exists when it runs gets a
// warehouse MAIN "Main", marked default, with the locations MAIN, QUARANTINE and TRANSIT, written to the trail as
// system:migration-0720. Needs Docker: one unmigrated database of its own. Run with:
//   pnpm --filter @bos/db exec vitest run src/warehouses-migration.test.ts
//
// The database is migrated up to the migration before 0720, two tenants and a second entity in the first are made,
// then the real runner applies 0720 and nothing after it.
import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { MIGRATIONS_FOLDER, runMigrations } from './migrate.js';
import { createTenantWithEntity } from './testing/fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

const TAG = '0720_warehouses';

interface JournalEntry {
  idx: number;
  when: number;
  tag: string;
}

interface Journal {
  entries: JournalEntry[];
}

let testDb: TestDatabase;
let pool: Pool;
let folder: string;
const entities: { tenantId: string; organizationId: string }[] = [];

/** A second legal entity of `tenantId`, written with the audit settings the trigger needs. */
async function insertEntity(tenantId: string): Promise<string> {
  const id = randomUUID();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `SELECT set_config('bos.actor_kind', 'system', true),
              set_config('bos.actor_id', 'warehouses-migration-test', true),
              set_config('bos.correlation_id', $1, true),
              set_config('bos.organization_id', $2, true)`,
      [randomUUID(), id],
    );
    await client.query(
      `INSERT INTO app.organizations (id, tenant_id, organization_id, name, code, legal_name, is_default)
       VALUES ($1, $2, $1, $3, $3, $3, false)`,
      [id, tenantId, `E-${id}`],
    );
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
  return id;
}

beforeAll(async () => {
  const journal = JSON.parse(
    await readFile(join(MIGRATIONS_FOLDER, 'meta/_journal.json'), 'utf8'),
  ) as Journal;
  const index = journal.entries.findIndex((entry) => entry.tag === TAG);
  expect(index, `${TAG} is in the journal`).toBeGreaterThan(0);

  folder = await mkdtemp(join(tmpdir(), 'bos-before-0720-'));
  await mkdir(join(folder, 'meta'));
  const before = journal.entries.slice(0, index);
  await writeFile(
    join(folder, 'meta/_journal.json'),
    JSON.stringify({ ...journal, entries: before }),
  );
  for (const entry of before) {
    await copyFile(join(MIGRATIONS_FOLDER, `${entry.tag}.sql`), join(folder, `${entry.tag}.sql`));
  }

  testDb = await createTestDatabase({ migrated: false });
  pool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  await runMigrations(testDb.ownerUrl, folder);

  const first = await createTenantWithEntity(pool);
  const second = await createTenantWithEntity(pool);
  entities.push(
    { tenantId: first.tenantId, organizationId: first.organizationId },
    { tenantId: first.tenantId, organizationId: await insertEntity(first.tenantId) },
    { tenantId: second.tenantId, organizationId: second.organizationId },
  );

  // Extend the folder through 0720 only, so a later migration cannot add rows of its own.
  await writeFile(
    join(folder, 'meta/_journal.json'),
    JSON.stringify({ ...journal, entries: journal.entries.slice(0, index + 1) }),
  );
  await copyFile(join(MIGRATIONS_FOLDER, `${TAG}.sql`), join(folder, `${TAG}.sql`));
  await runMigrations(testDb.ownerUrl, folder);
}, 180_000);

afterAll(async () => {
  await pool?.end();
  await testDb?.drop();
  if (folder !== undefined) await rm(folder, { recursive: true, force: true });
});

describe('0720 warehouses', () => {
  it('gives every existing entity a Main warehouse with three locations, written by the migration', async () => {
    for (const entity of entities) {
      const { rows: houses } = await pool.query<{
        id: string;
        tenant_id: string;
        code: string;
        name: string;
        is_default: boolean;
        status: string;
      }>(
        `SELECT id, tenant_id, code, name, is_default, status FROM app.warehouses
          WHERE organization_id = $1`,
        [entity.organizationId],
      );
      expect(houses.map(({ id: _id, ...rest }) => rest)).toEqual([
        {
          tenant_id: entity.tenantId,
          code: 'MAIN',
          name: 'Main',
          is_default: true,
          status: 'active',
        },
      ]);
      const { rows: locations } = await pool.query<{ code: string; kind: string; status: string }>(
        `SELECT code, kind, status FROM app.warehouse_locations
          WHERE organization_id = $1 AND warehouse_id = $2 ORDER BY code`,
        [entity.organizationId, houses[0]?.id],
      );
      expect(locations).toEqual([
        { code: 'MAIN', kind: 'storage', status: 'active' },
        { code: 'QUARANTINE', kind: 'quarantine', status: 'active' },
        { code: 'TRANSIT', kind: 'transit', status: 'active' },
      ]);
    }

    // One warehouse and three locations per entity in the database, each one on the trail.
    const { rows: count } = await pool.query<{ n: string }>(
      'SELECT count(*) AS n FROM app.organizations',
    );
    const total = Number(count[0]?.n);
    expect(total).toBeGreaterThanOrEqual(entities.length);
    const { rows: trail } = await pool.query<{ entity_type: string; n: string }>(
      `SELECT entity_type, count(*) AS n FROM audit.audit_events
        WHERE actor_id = 'system:migration-0720' GROUP BY entity_type ORDER BY entity_type`,
    );
    expect(trail).toEqual([
      { entity_type: 'warehouse_locations', n: String(total * 3) },
      { entity_type: 'warehouses', n: String(total) },
    ]);
  });
});
