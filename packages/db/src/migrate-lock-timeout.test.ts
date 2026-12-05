// The migration runner sets a lock timeout before it takes its advisory lock, so a statement that waits for a lock
// (another runner, a long query on a table it alters) ends in SQLSTATE 55P03 instead of freezing the upgrade.
// Needs Docker (createTestDatabase). Run with:
//   pnpm --filter @bos/db exec vitest run src/migrate-lock-timeout.test.ts
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Pool } from 'pg';
import { afterAll, beforeAll, expect, it } from 'vitest';

import { MIGRATION_LOCK_TIMEOUT_MS, runMigrations } from './migrate.js';
import { createTestDatabase } from './testing/test-database.js';

let folder: string;

beforeAll(async () => {
  // One migration that records the lock timeout it ran under.
  folder = await mkdtemp(join(tmpdir(), 'bos-lock-timeout-'));
  await mkdir(join(folder, 'meta'));
  await writeFile(
    join(folder, 'probe.sql'),
    "CREATE TABLE lock_probe AS SELECT current_setting('lock_timeout') AS value;",
  );
  await writeFile(
    join(folder, 'meta/_journal.json'),
    JSON.stringify({
      version: '7',
      dialect: 'postgresql',
      entries: [{ idx: 0, tag: 'probe', when: 1, version: '7', breakpoints: true }],
    }),
  );
});

afterAll(async () => {
  await rm(folder, { recursive: true, force: true });
});

it('runs the migration transaction with a 30 s lock timeout', async () => {
  const testDb = await createTestDatabase({ migrated: false });
  const url = testDb.adminUrl;
  const pool = new Pool({ connectionString: url });
  try {
    await runMigrations(url, folder);
    expect((await pool.query('SELECT value FROM lock_probe')).rows).toEqual([{ value: '30s' }]);
    expect(MIGRATION_LOCK_TIMEOUT_MS).toBe(30_000);
  } finally {
    await pool.end();
    await testDb.drop();
  }
}, 60_000);
