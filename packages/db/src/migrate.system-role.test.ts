// Integration tests for the migrate entry's role check (X-T03): with a tenant-policy migration pending, migrate
// refuses unless the bos_system probe passes, and nothing is applied. Needs Docker. M3 changes the cluster-wide role
// bos_system, so this file holds the advisory lock system-role.test.ts holds while it runs.
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Client, Pool } from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { probeBeforeMigrate } from './migrate.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

/** Shared with system-role.test.ts: both files change the cluster-wide role bos_system. */
const SYSTEM_ROLE_LOCK = 7_000_002;

let testDb: TestDatabase;
let admin: Pool;
let lock: Client;
let folder: string;

/** Two pending migrations: a policy on a table that exists, and a new table with its own policy. */
function writePolicyFolder(): string {
  const dir = mkdtempSync(join(tmpdir(), 'bos-migrate-role-'));
  mkdirSync(join(dir, 'meta'));
  const files: [string, string][] = [
    ['9001_policy_existing', "SELECT app.enable_tenant_rls('app.tenants');"],
    [
      '9002_policy_new',
      'CREATE TABLE app.brand_new (id uuid PRIMARY KEY, tenant_id uuid NOT NULL);\n--> statement-breakpoint\n' +
        "SELECT app.enable_tenant_rls('app.brand_new');",
    ],
  ];
  const entries = files.map(([tag], idx) => ({
    idx,
    version: '7',
    when: 1_900_000_000_000 + idx,
    tag,
    breakpoints: true,
  }));
  writeFileSync(
    join(dir, 'meta', '_journal.json'),
    JSON.stringify({ version: '7', dialect: 'postgresql', entries }),
  );
  for (const [tag, text] of files) writeFileSync(join(dir, `${tag}.sql`), text);
  return dir;
}

const appliedCount = async (): Promise<number> =>
  (await admin.query<{ n: number }>('SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations'))
    .rows[0]!.n;

beforeAll(async () => {
  testDb = await createTestDatabase();
  // Advisory locks are per database: both files lock in database postgres, as test-database.ts does.
  lock = new Client({ connectionString: testDb.urlFor('test', 'test', 'postgres') });
  await lock.connect();
  await lock.query('SELECT pg_advisory_lock($1)', [SYSTEM_ROLE_LOCK]);
  admin = new Pool({ connectionString: testDb.adminUrl, max: 1 });
  folder = writePolicyFolder();
});

afterEach(async () => {
  // Restore even when a case failed, or every later file that uses systemUrl breaks.
  await admin.query('ALTER ROLE bos_system BYPASSRLS');
});

afterAll(async () => {
  rmSync(folder, { recursive: true, force: true });
  await admin?.end();
  await lock?.query('SELECT pg_advisory_unlock($1)', [SYSTEM_ROLE_LOCK]);
  await lock?.end();
  await testDb?.drop();
});

describe('probeBeforeMigrate', () => {
  it('no pending policy migration: no probe', async () => {
    expect(await probeBeforeMigrate(testDb.ownerUrl, undefined)).toEqual({ ok: true });
  });

  it('a pending policy migration with no system URL is refused', async () => {
    const before = await appliedCount();
    const result = await probeBeforeMigrate(testDb.ownerUrl, undefined, folder);
    expect(result).toMatchObject({
      ok: false,
      reason: 'DATABASE_SYSTEM_URL is not set',
      pending: ['9001_policy_existing.sql'],
    });
    expect(await appliedCount()).toBe(before);
  });

  it('a pending policy migration with a broken role is refused, a correct role passes', async () => {
    const before = await appliedCount();
    await admin.query('ALTER ROLE bos_system NOBYPASSRLS');
    const refused = await probeBeforeMigrate(testDb.ownerUrl, testDb.systemUrl, folder);
    expect(refused.ok).toBe(false);
    if (refused.ok) return;
    expect(refused.failures.map((f) => f.check)).toContain('bypass_rls');
    expect(refused.pending).toEqual(['9001_policy_existing.sql']);
    expect(await appliedCount()).toBe(before);

    await admin.query('ALTER ROLE bos_system BYPASSRLS');
    expect(await probeBeforeMigrate(testDb.ownerUrl, testDb.systemUrl, folder)).toEqual({
      ok: true,
    });
  });
});
