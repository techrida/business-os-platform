// Integration test for migration 0420_attendance_devices_imports (P7 unit H17): the five tables ship empty, the raw
// log's guard function exists and is not executable by PUBLIC, the owner purge function is executable by bos_app only,
// and the application role keeps SELECT and INSERT on the raw log but loses UPDATE and DELETE. Needs Docker: one
// unmigrated database of its own. Run with:
//   pnpm --filter @bos/db exec vitest run src/attendance-migration.test.ts
//
// The database is migrated up to the migration before 0420, two entities are created, then the real runner applies
// the whole journal.
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { MIGRATIONS_FOLDER, runMigrations } from './migrate.js';
import { createTenantWithEntity } from './testing/fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

const TAG = '0420_attendance_devices_imports';
const PURGE = 'app.purge_raw_attendance_logs(uuid,uuid,timestamp with time zone)';

const TABLES = [
  'attendance_devices',
  'attendance_device_users',
  'attendance_import_batches',
  'raw_attendance_logs',
  'attendance_import_errors',
];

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

  folder = await mkdtemp(join(tmpdir(), 'bos-before-0420-'));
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

describe('0420_attendance_devices_imports', () => {
  it('S1 the migration adds empty tables and the two functions', async () => {
    const counts: Record<string, string> = {};
    for (const table of TABLES) {
      const { rows } = await pool.query<{ n: string }>(`SELECT count(*) AS n FROM app.${table}`);
      counts[table] = rows[0]?.n ?? '(no row)';
    }
    expect(counts).toEqual(Object.fromEntries(TABLES.map((table) => [table, '0'])));

    const { rows: functions } = await pool.query<{
      guard_exists: boolean;
      guard_public_can: boolean;
      purge_public_can: boolean;
      purge_app_can: boolean;
    }>(
      `SELECT to_regprocedure('app.raw_attendance_logs_guard()') IS NOT NULL AS guard_exists,
              has_function_privilege('public', 'app.raw_attendance_logs_guard()', 'EXECUTE') AS guard_public_can,
              has_function_privilege('public', $1::text, 'EXECUTE') AS purge_public_can,
              has_function_privilege('bos_app', $1::text, 'EXECUTE') AS purge_app_can`,
      [PURGE],
    );
    expect(functions).toEqual([
      { guard_exists: true, guard_public_can: false, purge_public_can: false, purge_app_can: true },
    ]);

    const { rows: rights } = await pool.query<{
      can_select: boolean;
      can_insert: boolean;
      can_update: boolean;
      can_delete: boolean;
    }>(
      `SELECT has_table_privilege('bos_app', 'app.raw_attendance_logs', 'SELECT') AS can_select,
              has_table_privilege('bos_app', 'app.raw_attendance_logs', 'INSERT') AS can_insert,
              has_table_privilege('bos_app', 'app.raw_attendance_logs', 'UPDATE') AS can_update,
              has_table_privilege('bos_app', 'app.raw_attendance_logs', 'DELETE') AS can_delete`,
    );
    expect(rights).toEqual([
      { can_select: true, can_insert: true, can_update: false, can_delete: false },
    ]);
  });
});
