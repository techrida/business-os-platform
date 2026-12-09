// Integration test for migration 0395 (P7 unit H14): the five expense tables arrive empty. No category, limit or
// claim ships; Finance creates the categories after the upgrade (tools/release/manual-steps/p7/h14.md).
// Needs Docker. Run with:
//   pnpm --filter @bos/db exec vitest run src/expenses-migration.test.ts
//
// The database is migrated with the real SQL up to the migration before 0395, seeded with two entities, then
// migrated with the real runner through 0395 only.
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { MIGRATIONS_FOLDER, runMigrations } from './migrate.js';
import { createTenantWithEntity } from './testing/fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

const TAG = '0395_expense_claims';
const TABLES = [
  'app.expense_categories',
  'app.expense_policy_limits',
  'app.expense_claims',
  'app.expense_claim_lines',
  'app.expense_claim_receipts',
];

interface JournalEntry {
  idx: number;
  when: number;
  tag: string;
}

let testDb: TestDatabase;
let owner: Pool;
const folders: string[] = [];

/** A migrations folder holding the journal's entries up to `end` (exclusive), as the real runner reads it. */
async function folderOf(
  journal: { entries: JournalEntry[] },
  end: number,
  name: string,
): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), `bos-${name}-`));
  folders.push(folder);
  await mkdir(join(folder, 'meta'));
  const entries = journal.entries.slice(0, end);
  await writeFile(join(folder, 'meta/_journal.json'), JSON.stringify({ ...journal, entries }));
  for (const entry of entries) {
    await copyFile(join(MIGRATIONS_FOLDER, `${entry.tag}.sql`), join(folder, `${entry.tag}.sql`));
  }
  return folder;
}

beforeAll(async () => {
  testDb = await createTestDatabase({ migrated: false });
  owner = new Pool({ connectionString: testDb.ownerUrl, max: 2 });

  const journal = JSON.parse(
    await readFile(join(MIGRATIONS_FOLDER, 'meta/_journal.json'), 'utf8'),
  ) as { entries: JournalEntry[] };
  const index = journal.entries.findIndex((entry) => entry.tag === TAG);
  expect(index, `${TAG} is in the journal`).toBeGreaterThan(0);
  await runMigrations(testDb.ownerUrl, await folderOf(journal, index, 'before-0395'));

  await createTenantWithEntity(owner);
  await createTenantWithEntity(owner);

  await runMigrations(testDb.ownerUrl, await folderOf(journal, index + 1, 'through-0395'));
}, 180_000);

afterAll(async () => {
  await owner?.end();
  await testDb?.drop();
  for (const folder of folders) await rm(folder, { recursive: true, force: true });
});

describe('0395_expense_claims on a database with entities', () => {
  it('S1 the migration ships no category and no claim', async () => {
    for (const table of TABLES) {
      const { rows } = await owner.query<{ n: string }>(`SELECT count(*) AS n FROM ${table}`);
      expect(rows[0]?.n, table).toBe('0');
    }
  });
});
