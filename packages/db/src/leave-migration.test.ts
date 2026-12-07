// Integration test for migrations 0390_leave_setup and 0391_leave_types_seed (P7 unit H11): every entity that exists
// before 0390 gets the nine leave types as drafts, with no rule and confirmed_at NULL, and 0391 can run again without
// adding a row. Needs Docker: one unmigrated database of its own. Run with:
//   pnpm --filter @bos/db exec vitest run src/leave-migration.test.ts
//
// The database is migrated up to the migration before 0390, two tenants with one entity each are inserted as
// bos_owner, then the real migrations are applied through 0391 and nothing after it (R-61: a later migration that adds
// leave types would move the counts).
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { MIGRATIONS_FOLDER, runMigrations } from './migrate.js';
import { createTenantWithEntity } from './testing/fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

const FIRST = '0390_leave_setup';
const SEED = '0391_leave_types_seed';

/** DEFAULT_LEAVE_TYPES of the API (H11 section 8d), copied as a literal. */
const DEFAULT_LEAVE_TYPES = [
  { key: 'annual', name: 'Annual leave', paid: true, sensitive: false },
  { key: 'sick', name: 'Sick leave', paid: true, sensitive: true },
  { key: 'casual', name: 'Casual leave', paid: true, sensitive: false },
  { key: 'maternity', name: 'Maternity leave', paid: true, sensitive: true },
  { key: 'paternity', name: 'Paternity leave', paid: true, sensitive: true },
  { key: 'bereavement', name: 'Bereavement leave', paid: true, sensitive: true },
  { key: 'unpaid', name: 'Unpaid leave', paid: false, sensitive: false },
  { key: 'compensatory', name: 'Compensatory leave', paid: true, sensitive: false },
  { key: 'other', name: 'Other leave', paid: true, sensitive: false },
];

interface Journal {
  entries: { idx: number; when: number; tag: string }[];
}

interface TypeRow {
  organization_id: string;
  key: string;
  name: string;
  paid: boolean;
  sensitive: boolean;
  status: string;
  confirmed_at: Date | null;
}

let testDb: TestDatabase;
let pool: Pool;
let folder: string;
const tenants: string[] = [];
const entities: string[] = [];

/** Writes a journal holding `entries` into the temporary folder and copies their files in. */
async function writeFolder(journal: Journal, entries: Journal['entries']): Promise<void> {
  await writeFile(join(folder, 'meta/_journal.json'), JSON.stringify({ ...journal, entries }));
  for (const entry of entries) {
    await copyFile(join(MIGRATIONS_FOLDER, `${entry.tag}.sql`), join(folder, `${entry.tag}.sql`));
  }
}

async function typeRows(): Promise<TypeRow[]> {
  const { rows } = await pool.query<TypeRow>(
    `SELECT organization_id, key, name, paid, sensitive, status, confirmed_at
       FROM app.leave_types WHERE tenant_id = ANY($1::uuid[]) ORDER BY organization_id, key`,
    [tenants],
  );
  return rows;
}

/** Runs every statement of 0391 again as one transaction, the way the runner does. */
async function runSeedAgain(): Promise<void> {
  const statements = (await readFile(join(MIGRATIONS_FOLDER, `${SEED}.sql`), 'utf8')).split(
    '--> statement-breakpoint',
  );
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const statement of statements) await client.query(statement);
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
  const first = journal.entries.findIndex((entry) => entry.tag === FIRST);
  const seed = journal.entries.findIndex((entry) => entry.tag === SEED);
  expect(first, `${FIRST} is in the journal`).toBeGreaterThan(0);
  expect(seed, `${SEED} follows ${FIRST}`).toBe(first + 1);

  folder = await mkdtemp(join(tmpdir(), 'bos-before-0390-'));
  await mkdir(join(folder, 'meta'));
  await writeFolder(journal, journal.entries.slice(0, first));

  testDb = await createTestDatabase({ migrated: false });
  pool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  await runMigrations(testDb.ownerUrl, folder);

  for (let i = 0; i < 2; i += 1) {
    const entity = await createTenantWithEntity(pool);
    tenants.push(entity.tenantId);
    entities.push(entity.organizationId);
  }

  await writeFolder(journal, journal.entries.slice(0, seed + 1));
  await runMigrations(testDb.ownerUrl, folder);
}, 180_000);

afterAll(async () => {
  await pool?.end();
  await testDb?.drop();
  if (folder !== undefined) await rm(folder, { recursive: true, force: true });
});

describe('S1 0391 ships nine draft types per entity and is re-runnable', () => {
  it('seeds the nine draft, unconfirmed types per entity, adds nothing on a second run and ships no rule', async () => {
    const expected = [...entities].sort().flatMap((organizationId) =>
      [...DEFAULT_LEAVE_TYPES]
        .sort((a, b) => a.key.localeCompare(b.key))
        .map((type) => ({
          organization_id: organizationId,
          ...type,
          status: 'draft',
          confirmed_at: null,
        })),
    );
    const before = await typeRows();
    expect(before).toHaveLength(18);
    expect(before).toEqual(expected);

    await runSeedAgain();
    expect(await typeRows()).toEqual(expected);

    const { rows } = await pool.query<{ n: string }>(
      'SELECT count(*) AS n FROM app.leave_type_policies WHERE tenant_id = ANY($1::uuid[])',
      [tenants],
    );
    expect(Number(rows[0]?.n)).toBe(0);
  });
});
