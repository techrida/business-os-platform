// Integration test for migration 0375_work_calendar (P7 unit H09): every entity that exists before 0375 gets one default
// calendar named "Company calendar" and one open Saturday weekend rule, not confirmed, written under the migration's
// audit actor. Needs Docker: one unmigrated database of its own. Run with:
//   pnpm --filter @bos/db exec vitest run src/work-calendar-migration.test.ts
//
// The database is migrated up to the migration before 0375, two tenants with three entities in all are inserted as
// bos_owner, then the real migrations folder is applied.
import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { MIGRATIONS_FOLDER, runMigrations } from './migrate.js';
import { createTenantWithEntity } from './testing/fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

const TAG = '0375_work_calendar';

interface Journal {
  entries: { idx: number; when: number; tag: string }[];
}

let testDb: TestDatabase;
let pool: Pool;
let folder: string;
const tenants: string[] = [];
const entities: string[] = [];

/** A second legal entity of `tenantId`, written as bos_owner with the audit settings the triggers need. */
async function insertEntity(tenantId: string): Promise<string> {
  const id = randomUUID();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `SELECT set_config('bos.actor_kind', 'system', true),
              set_config('bos.actor_id', 'work-calendar-migration-test', true),
              set_config('bos.correlation_id', $1, true),
              set_config('bos.tenant_id', $2, true),
              set_config('bos.organization_id', $3, true)`,
      [randomUUID(), tenantId, id],
    );
    await client.query(
      `INSERT INTO app.organizations (id, tenant_id, organization_id, name, code, legal_name, is_default)
       VALUES ($1, $2, $1, $3, $3, $3, false)`,
      [id, tenantId, `E-${id.slice(0, 8)}`],
    );
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
  return id;
}

beforeAll(async () => {
  const journal = JSON.parse(
    await readFile(join(MIGRATIONS_FOLDER, 'meta/_journal.json'), 'utf8'),
  ) as Journal;
  const index = journal.entries.findIndex((entry) => entry.tag === TAG);
  expect(index, `${TAG} is in the journal`).toBeGreaterThan(0);

  folder = await mkdtemp(join(tmpdir(), 'bos-before-0375-'));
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

  const a = await createTenantWithEntity(pool);
  const b = await createTenantWithEntity(pool);
  tenants.push(a.tenantId, b.tenantId);
  entities.push(a.organizationId, b.organizationId, await insertEntity(a.tenantId));

  await runMigrations(testDb.ownerUrl, MIGRATIONS_FOLDER);
}, 180_000);

afterAll(async () => {
  await pool?.end();
  await testDb?.drop();
  if (folder !== undefined) await rm(folder, { recursive: true, force: true });
});

describe('0375 seeds a default work calendar per entity', () => {
  it('each existing entity gets one unconfirmed Saturday calendar, audited by the migration', async () => {
    const calendars = await pool.query<{
      id: string;
      organization_id: string;
      name: string;
      is_default: boolean;
    }>(
      `SELECT id, organization_id, name, is_default FROM app.work_calendars WHERE tenant_id = ANY($1::uuid[])`,
      [tenants],
    );
    expect(calendars.rows.map((r) => r.organization_id).sort()).toEqual([...entities].sort());
    expect(calendars.rows.every((r) => r.name === 'Company calendar' && r.is_default)).toBe(true);

    const rules = await pool.query<{
      id: string;
      calendar_id: string;
      effective_from: string;
      effective_to: string | null;
      weekend_days: number[];
      half_days: number[];
      confirmed_at: Date | null;
      created_by: string | null;
    }>(
      `SELECT id, calendar_id, effective_from::text, effective_to::text, weekend_days, half_days, confirmed_at, created_by
         FROM app.work_calendar_weekend_rules WHERE tenant_id = ANY($1::uuid[])`,
      [tenants],
    );
    expect(rules.rows.map((r) => r.calendar_id).sort()).toEqual(
      calendars.rows.map((r) => r.id).sort(),
    );
    for (const rule of rules.rows) {
      expect(rule).toMatchObject({
        effective_from: '2000-01-01',
        effective_to: null,
        weekend_days: [6],
        half_days: [],
        confirmed_at: null,
        created_by: null,
      });
    }

    const audited = await pool.query<{ entity_id: string }>(
      `SELECT entity_id FROM audit.audit_events
        WHERE tenant_id = ANY($1::uuid[]) AND actor_id = 'system:migration-0375'
          AND entity_type IN ('work_calendars', 'work_calendar_weekend_rules')`,
      [tenants],
    );
    expect(audited.rows.map((r) => r.entity_id).sort()).toEqual(
      [...calendars.rows.map((r) => r.id), ...rules.rows.map((r) => r.id)].sort(),
    );
  });
});
