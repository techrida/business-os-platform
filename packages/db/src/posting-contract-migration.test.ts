// Integration test for migration 0350_posting_contract (P7 unit F01): every existing entity gets one gl_books row in
// state setup with the column defaults, and an old posting event stays as it was (schema_version 1, no accounting
// date, no reversal). Needs Docker: one unmigrated database of its own on the run's shared postgres:16-alpine.
// Run with:
//   pnpm --filter @bos/db exec vitest run src/posting-contract-migration.test.ts
//
// The database is migrated up to the migration before 0350, one tenant with two entities and one old posting event
// is written the way old data looks, then the real runner applies the rest of the journal. Writes set the bos.*
// audit settings the triggers demand.
import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { MIGRATIONS_FOLDER, runMigrations } from './migrate.js';
import { createTenantWithEntity, type TenantWithEntity } from './testing/fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

const TAG = '0350_posting_contract';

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
let url: string;
let folder: string;

let tenant: TenantWithEntity;
let secondEntityId: string;
let oldEventId: string;

/** One transaction as bos_owner with the audit settings the triggers need. */
async function writeAs<T>(
  org: TenantWithEntity,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `SELECT set_config('bos.actor_kind', 'system', true),
              set_config('bos.actor_id', 'posting-contract-migration-test', true),
              set_config('bos.correlation_id', $1, true),
              set_config('bos.organization_id', $2, true)`,
      [randomUUID(), org.organizationId],
    );
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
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
  const index = journal.entries.findIndex((entry) => entry.tag === TAG);
  expect(index, `${TAG} is in the journal`).toBeGreaterThan(0);

  folder = await mkdtemp(join(tmpdir(), 'bos-before-0350-'));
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
  url = testDb.ownerUrl;
  pool = new Pool({ connectionString: url, max: 2 });
  await runMigrations(url, folder);

  tenant = await createTenantWithEntity(pool);
  secondEntityId = randomUUID();
  await writeAs(tenant, async (client) => {
    await client.query(
      `INSERT INTO app.organizations (id, tenant_id, organization_id, name, code, legal_name, is_default)
       VALUES ($1, $2, $1, $3, $3, $3, false)`,
      [secondEntityId, tenant.tenantId, `E-${secondEntityId}`],
    );
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO app.posting_events (tenant_id, organization_id, source_type, source_id, event)
       VALUES ($1, $2, 'tax_invoice', $3, 'invoice_issued') RETURNING id`,
      [tenant.tenantId, tenant.organizationId, randomUUID()],
    );
    oldEventId = rows[0]?.id ?? '';
  });

  await runMigrations(url, MIGRATIONS_FOLDER);
}, 180_000);

afterAll(async () => {
  await pool?.end();
  await testDb?.drop();
  if (folder !== undefined) await rm(folder, { recursive: true, force: true });
});

describe('0350 books rows and old posting events', () => {
  it('gives every existing entity one books row in state setup', async () => {
    const { rows } = await pool.query(
      `SELECT organization_id, state, late_date_policy, rounding_tolerance_npr, current_generation
         FROM app.gl_books WHERE tenant_id = $1 ORDER BY organization_id`,
      [tenant.tenantId],
    );
    expect(rows).toEqual(
      [tenant.organizationId, secondEntityId].sort().map((organizationId) => ({
        organization_id: organizationId,
        state: 'setup',
        late_date_policy: 'first_open_period',
        rounding_tolerance_npr: '0.05',
        current_generation: 0,
      })),
    );
  });

  it('keeps old posting events as schema_version 1 with no accounting date', async () => {
    const { rows } = await pool.query(
      'SELECT schema_version, accounting_date, reverses_event_id FROM app.posting_events WHERE id = $1',
      [oldEventId],
    );
    expect(rows).toEqual([{ schema_version: 1, accounting_date: null, reverses_event_id: null }]);
  });
});
