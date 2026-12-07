// Integration test for migration 0400_shifts (P7 unit H19): no shift and no assignment ship, and the overlap guard
// function exists and is not executable by PUBLIC. Needs Docker: one unmigrated database of its own. Run with:
//   pnpm --filter @bos/db exec vitest run src/attendance-shifts-migration.test.ts
//
// The database is migrated up to the migration before 0400, two entities are created, then the real runner applies
// the whole journal.
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { MIGRATIONS_FOLDER, runMigrations } from './migrate.js';
import { createTenantWithEntity } from './testing/fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

const TAG = '0400_shifts';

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

beforeAll(async () => {
  const journal = JSON.parse(
    await readFile(join(MIGRATIONS_FOLDER, 'meta/_journal.json'), 'utf8'),
  ) as Journal;
  const index = journal.entries.findIndex((entry) => entry.tag === TAG);
  expect(index, `${TAG} is in the journal`).toBeGreaterThan(0);

  folder = await mkdtemp(join(tmpdir(), 'bos-before-0400-'));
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
  await createTenantWithEntity(pool);
  await createTenantWithEntity(pool);
  await runMigrations(testDb.ownerUrl, MIGRATIONS_FOLDER);
}, 180_000);

afterAll(async () => {
  await pool?.end();
  await testDb?.drop();
  if (folder) await rm(folder, { recursive: true, force: true });
});

describe('0400_shifts', () => {
  it('S1 the migration ships no shift and no assignment', async () => {
    const { rows: counts } = await pool.query<{ shifts: string; assignments: string }>(
      `SELECT (SELECT count(*) FROM app.shifts) AS shifts,
              (SELECT count(*) FROM app.shift_assignments) AS assignments`,
    );
    expect(counts[0]).toEqual({ shifts: '0', assignments: '0' });
    const { rows: guard } = await pool.query<{ exists: boolean; public_can: boolean }>(
      `SELECT to_regprocedure('app.shift_assignments_guard()') IS NOT NULL AS exists,
              has_function_privilege('public', 'app.shift_assignments_guard()', 'EXECUTE') AS public_can`,
    );
    expect(guard[0]).toEqual({ exists: true, public_can: false });
  });
});
