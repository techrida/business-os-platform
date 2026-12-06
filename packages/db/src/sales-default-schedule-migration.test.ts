// Integration test for migration 0872_sales_default_schedule_by_kind (C18, CH-9) on a real postgres:16-alpine
// (Testcontainers, needs Docker).
// Run with: pnpm --filter @bos/db exec vitest run src/sales-default-schedule-migration.test.ts
//
// The single setting `sales.default_schedule` becomes `sales.default_schedule_by_kind`, one schedule per sale kind,
// per entity. The test drives the real SQL file through the real runner:
//   1. migrate a fresh database up to the migration before 0872 only (the journal is cut there),
//   2. seed settings the way a live company would hold them (append-only versions, written as the owner role
//      with the bos.actor_* preamble that the audit trigger on app.settings requires),
//   3. run the full runner, which applies 0872 and everything after it to that populated database,
//   4. read the settings back, then execute the 0872 text a second time to prove it is idempotent.
import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { MIGRATIONS_FOLDER, runMigrations } from './migrate.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

const OLD_KEY = 'sales.default_schedule';
const NEW_KEY = 'sales.default_schedule_by_kind';
const MIGRATION_TAG = '0872_sales_default_schedule_by_kind';

const SIXTY_TWENTY_TWENTY = [
  { label: 'Advance 60%', percent: '60', trigger: 'advance' },
  { label: 'Milestone 20%', percent: '20', trigger: 'milestone' },
  { label: 'Final 20%', percent: '20', trigger: 'uat' },
];
const FIFTY_FIFTY = [
  { label: 'Advance 50%', percent: '50', trigger: 'advance' },
  { label: 'Final 50%', percent: '50', trigger: 'uat' },
];
const HAND_MADE = {
  goods: [{ label: 'Advance 100%', percent: '100', trigger: 'advance' }],
  service: FIFTY_FIFTY,
  mixed: FIFTY_FIFTY,
};

interface JournalEntry {
  idx: number;
  when: number;
  tag: string;
}

interface SettingRow {
  id: string;
  tenant_id: string;
  organization_id: string;
  key: string;
  version: number;
  value: unknown;
}

let testDb: TestDatabase;
let owner: Pool;
let databaseUrl: string;
let cutFolder: string;

// One entity per scenario. Ids are filled in by the seed.
const entities: Record<'E1' | 'E2' | 'E3', { tenantId: string; organizationId: string }> = {
  E1: { tenantId: '', organizationId: '' },
  E2: { tenantId: '', organizationId: '' },
  E3: { tenantId: '', organizationId: '' },
};
let before: SettingRow[];
let after: SettingRow[];

/** One transaction as the owner role, with the bos.* preamble the audit trigger needs (like withTx). */
async function inTx<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await owner.connect();
  try {
    await c.query('BEGIN');
    const preamble: Record<string, string> = {
      'bos.actor_kind': 'system',
      'bos.actor_id': 'sales-default-schedule-migration-test',
      'bos.correlation_id': randomUUID(),
      'bos.ip': '',
      'bos.user_agent': '',
    };
    for (const [key, value] of Object.entries(preamble)) {
      await c.query('SELECT set_config($1, $2, true)', [key, value]);
    }
    const result = await fn(c);
    await c.query('COMMIT');
    return result;
  } catch (error) {
    await c.query('ROLLBACK');
    throw error;
  } finally {
    c.release();
  }
}

async function seedEntity(c: PoolClient, code: keyof typeof entities): Promise<void> {
  const tenant = (
    await c.query<{ id: string }>('INSERT INTO app.tenants DEFAULT VALUES RETURNING id')
  ).rows[0]!.id;
  const org = await c.query<{ id: string }>(
    `INSERT INTO app.organizations (tenant_id, code, name, legal_name)
     VALUES ($1, $2, $2, $2 || ' Ltd') RETURNING id`,
    [tenant, code],
  );
  entities[code] = { tenantId: tenant, organizationId: org.rows[0]!.id };
}

async function saveSetting(
  c: PoolClient,
  code: keyof typeof entities,
  key: string,
  version: number,
  value: unknown,
): Promise<void> {
  await c.query(
    `INSERT INTO app.settings (tenant_id, organization_id, key, version, value)
     VALUES ($1, $2, $3, $4, $5::jsonb)`,
    [entities[code].tenantId, entities[code].organizationId, key, version, JSON.stringify(value)],
  );
}

async function readSettings(): Promise<SettingRow[]> {
  const { rows } = await owner.query<SettingRow>(
    `SELECT id, tenant_id, organization_id, key, version, value
       FROM app.settings ORDER BY tenant_id, organization_id, key, version`,
  );
  return rows;
}

function rowsOf(rows: SettingRow[], code: keyof typeof entities, key: string): SettingRow[] {
  const { tenantId, organizationId } = entities[code];
  return rows.filter(
    (r) => r.tenant_id === tenantId && r.organization_id === organizationId && r.key === key,
  );
}

/** The statements of one migration file, as drizzle splits them. */
async function statementsOf(tag: string): Promise<string[]> {
  const text = await readFile(join(MIGRATIONS_FOLDER, `${tag}.sql`), 'utf8');
  return text
    .split('--> statement-breakpoint')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

beforeAll(async () => {
  testDb = await createTestDatabase({ migrated: false });
  databaseUrl = testDb.ownerUrl;
  owner = new Pool({ connectionString: databaseUrl, max: 2 });

  const journal = JSON.parse(
    await readFile(join(MIGRATIONS_FOLDER, 'meta/_journal.json'), 'utf8'),
  ) as { entries: JournalEntry[] };

  // The real journal and SQL before 0872: the state of a company that has not yet received it.
  const at = journal.entries.findIndex((e) => e.tag === MIGRATION_TAG);
  expect(at, 'journal lists 0872').toBeGreaterThan(0);
  cutFolder = await mkdtemp(join(tmpdir(), 'bos-sales-schedule-'));
  await mkdir(join(cutFolder, 'meta'));
  const cut = journal.entries.slice(0, at);
  await writeFile(
    join(cutFolder, 'meta/_journal.json'),
    JSON.stringify({ ...journal, entries: cut }),
  );
  for (const entry of cut) {
    await copyFile(
      join(MIGRATIONS_FOLDER, `${entry.tag}.sql`),
      join(cutFolder, `${entry.tag}.sql`),
    );
  }
  await runMigrations(databaseUrl, cutFolder);
  expect(await statementsOf(MIGRATION_TAG)).not.toHaveLength(0);

  // Seed what companies hold before 0872. Settings are append-only, so each save is the next version.
  await inTx(async (c) => {
    await seedEntity(c, 'E1');
    await seedEntity(c, 'E2');
    await seedEntity(c, 'E3');
    // E1 saved the old key twice; the latest version is 50/50.
    await saveSetting(c, 'E1', OLD_KEY, 1, SIXTY_TWENTY_TWENTY);
    await saveSetting(c, 'E1', OLD_KEY, 2, FIFTY_FIFTY);
    // E2 never saved the old key, but holds another setting.
    await saveSetting(c, 'E2', 'format.date_pattern', 1, 'dd-mm-yyyy');
    // E3 already has the new key (a hand-made row): it must not gain a competing version.
    await saveSetting(c, 'E3', OLD_KEY, 1, SIXTY_TWENTY_TWENTY);
    await saveSetting(c, 'E3', NEW_KEY, 1, HAND_MADE);
  });
  before = await readSettings();

  // The real runner applies 0872 and the later migrations by hash to the populated database.
  await runMigrations(databaseUrl);
  after = await readSettings();
}, 180_000);

afterAll(async () => {
  await owner?.end();
  await testDb?.drop();
  if (cutFolder) await rm(cutFolder, { recursive: true, force: true });
});

describe('0872_sales_default_schedule_by_kind on real Postgres', () => {
  it('gives an entity that saved a schedule the same schedule for goods, service and mixed', () => {
    const rows = rowsOf(after, 'E1', NEW_KEY);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      version: 1,
      value: { goods: FIFTY_FIFTY, service: FIFTY_FIFTY, mixed: FIFTY_FIFTY },
    });
  });

  it('writes nothing for an entity that never saved the old key', () => {
    expect(rowsOf(after, 'E2', NEW_KEY)).toHaveLength(0);
  });

  it('does not add a version to an entity that already has the new key', () => {
    const rows = rowsOf(after, 'E3', NEW_KEY);
    expect(rows).toEqual(rowsOf(before, 'E3', NEW_KEY));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ version: 1, value: HAND_MADE });
  });

  it('is idempotent: executing the SQL file again adds no row', async () => {
    const statements = await statementsOf(MIGRATION_TAG);
    for (let run = 0; run < 2; run++) {
      // The first statement sets transaction-local settings, so all of them share one transaction.
      await inTx(async (c) => {
        for (const statement of statements) await c.query(statement);
      });
    }
    const again = await readSettings();
    expect(again).toHaveLength(after.length);
    expect(again).toEqual(after);
  });
});
