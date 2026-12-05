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

it('gives up with 55P03 when another session holds the migration lock', async () => {
  const testDb = await createTestDatabase({ migrated: false });
  const url = testDb.adminUrl;
  const holder = new Pool({ connectionString: url, max: 1 });
  let timer: NodeJS.Timeout | undefined;
  let first: string | undefined;
  try {
    const held = await holder.connect();
    await held.query("SELECT pg_advisory_lock(hashtext('bos:migrations'))");
    const outcome = runMigrations(url, folder, { lockTimeoutMs: 300 }).then(
      () => 'applied',
      (error: unknown) => (error as { code?: string }).code ?? 'no code',
    );
    try {
      first = await Promise.race([
        outcome,
        new Promise<string>((resolve) => {
          timer = setTimeout(() => resolve('still waiting'), 5_000);
        }),
      ]);
    } finally {
      // Release the lock and let the runner finish before the pool ends, also when the race failed.
      await held.query("SELECT pg_advisory_unlock(hashtext('bos:migrations'))");
      held.release();
      await outcome;
      await holder.end();
      clearTimeout(timer);
    }
    expect(first).toBe('55P03');
    const check = new Pool({ connectionString: url });
    try {
      expect((await check.query("SELECT to_regclass('public.lock_probe') AS name")).rows).toEqual([
        { name: null },
      ]);
    } finally {
      await check.end();
    }
  } finally {
    await testDb.drop();
  }
}, 60_000);
