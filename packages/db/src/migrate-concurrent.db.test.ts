// runMigrations builds the concurrent index files after the main transaction commits. PostgreSQL refuses
// CREATE INDEX CONCURRENTLY inside a transaction block, so a valid index proves the lane ran outside one.
// Needs Docker (createTestDatabase). Run with:
//   pnpm --filter @bos/db exec vitest run src/migrate-concurrent.db.test.ts
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { runMigrations } from './migrate.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

const INDEX_STATE = `SELECT i.indisvalid, i.indisunique FROM pg_index i
  JOIN pg_class c ON c.oid = i.indexrelid WHERE c.relname = 'lane_probe_v_idx'`;

let mainFolder: string;
let laneFolder: string;

beforeAll(async () => {
  mainFolder = await mkdtemp(join(tmpdir(), 'bos-concurrent-main-'));
  await mkdir(join(mainFolder, 'meta'));
  await writeFile(
    join(mainFolder, 'meta/_journal.json'),
    JSON.stringify({
      version: '7',
      dialect: 'postgresql',
      entries: [{ idx: 0, tag: 'base', when: 1, version: '7', breakpoints: true }],
    }),
  );
  await writeFile(
    join(mainFolder, 'base.sql'),
    'CREATE TABLE public.lane_probe (id int, v text); INSERT INTO public.lane_probe SELECT g, md5(g::text) FROM generate_series(1, 1000) g;',
  );
  laneFolder = await mkdtemp(join(tmpdir(), 'bos-concurrent-'));
  await writeFile(
    join(laneFolder, '0005_lane_probe_v_idx.sql'),
    '-- Speeds up the probe list.\nCREATE INDEX CONCURRENTLY IF NOT EXISTS lane_probe_v_idx\n  ON public.lane_probe (v);\n',
  );
});

afterAll(async () => {
  await rm(mainFolder, { recursive: true, force: true });
  await rm(laneFolder, { recursive: true, force: true });
});

describe('one database, migrated twice', () => {
  let testDb: TestDatabase;
  let pool: Pool;

  beforeAll(async () => {
    testDb = await createTestDatabase({ migrated: false });
    pool = new Pool({ connectionString: testDb.adminUrl });
  }, 60_000);

  afterAll(async () => {
    await pool.end();
    await testDb.drop();
  });

  it('builds the index after the migration transaction commits', async () => {
    await runMigrations(testDb.adminUrl, mainFolder, { concurrentFolder: laneFolder });
    expect((await pool.query(INDEX_STATE)).rows).toEqual([
      { indisvalid: true, indisunique: false },
    ]);
  }, 60_000);

  it('running migrate again is a no-op that still passes', async () => {
    await runMigrations(testDb.adminUrl, mainFolder, { concurrentFolder: laneFolder });
    expect((await pool.query(INDEX_STATE)).rows).toEqual([
      { indisvalid: true, indisunique: false },
    ]);
    expect((await pool.query('SELECT id FROM drizzle.__drizzle_migrations')).rows).toHaveLength(1);
  }, 60_000);
});

it('drops an invalid leftover index and builds it again', async () => {
  const testDb = await createTestDatabase({ migrated: false });
  const pool = new Pool({ connectionString: testDb.adminUrl });
  try {
    await runMigrations(testDb.adminUrl, mainFolder, { concurrentFolder: null });
    await pool.query("INSERT INTO public.lane_probe VALUES (1001, 'dup'), (1002, 'dup')");
    // A failed concurrent build leaves an invalid index behind, which IF NOT EXISTS alone would skip forever.
    await expect(
      pool.query('CREATE UNIQUE INDEX CONCURRENTLY lane_probe_v_idx ON public.lane_probe (v)'),
    ).rejects.toThrow();
    expect((await pool.query(INDEX_STATE)).rows).toEqual([
      { indisvalid: false, indisunique: true },
    ]);
    await runMigrations(testDb.adminUrl, mainFolder, { concurrentFolder: laneFolder });
    expect((await pool.query(INDEX_STATE)).rows).toEqual([
      { indisvalid: true, indisunique: false },
    ]);
  } finally {
    await pool.end();
    await testDb.drop();
  }
}, 60_000);
