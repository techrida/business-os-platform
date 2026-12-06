// Integration test for migration 0415_timesheet_reporting_line (P7 H08): an entity whose current timesheet_entry route
// is still the shipped version 1 moves to version 2 (stage 1 on the reporting line) and version 1 is retired; an
// entity whose route was edited keeps it and gets one audit row; an entity with no timesheet workflow gets none; and
// running the statements again changes nothing. Needs Docker: one unmigrated database of its own. Run with:
//   pnpm --filter @bos/db exec vitest run src/timesheet-reporting-line-migration.test.ts
//
// The database is migrated up to the migration before 0415, three entities are seeded, then the real runner applies
// 0415 and nothing after it.
import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { MIGRATIONS_FOLDER, runMigrations } from './migrate.js';
import { createTenantWithEntity, type TenantWithEntity } from './testing/fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

const TAG = '0415_timesheet_reporting_line';

interface JournalEntry {
  idx: number;
  when: number;
  tag: string;
}

interface Journal {
  entries: JournalEntry[];
}

const SLA = {
  remindAfterHours: 24,
  escalateAfterHours: 72,
  escalateTo: { role: 'operations_head' },
};
const PROJECT_MANAGER = {
  id: 'project_manager',
  kind: 'fact_user',
  fact: 'projectManagerUserId',
  fallbackRoles: ['operations_head', 'management'],
  reason: 'Project Manager approval of time logged on the project',
};
const spec = (lineManager: Record<string, unknown>) => ({
  documentType: 'timesheet_entry',
  steps: [lineManager, PROJECT_MANAGER],
  rules: [],
  distinctApprovers: true,
  sla: SLA,
});
const V1_LINE = {
  id: 'line_manager',
  kind: 'department_head',
  fallbackRoles: ['operations_head', 'management'],
  reason: "Line manager approval: the head of the employee's department",
};
const V_OLD = spec(V1_LINE);
const V_NEW = spec({
  id: 'line_manager',
  kind: 'fact_user',
  fact: 'lineManagerUserId',
  fallbackRoles: ['operations_head', 'management'],
  reason: 'Line manager approval: the reporting line of the employee',
});

let testDb: TestDatabase;
let pool: Pool;
let folder: string;
let sql0415: string[];

let shipped: TenantWithEntity;
let edited: TenantWithEntity;
let none: TenantWithEntity;
/** The route is keyed `custom_timesheet` but its document type is timesheet_entry: submit finds it by type. */
let customKey: TenantWithEntity;
/** A definition keyed `timesheet_entry` for another document type: not a timesheet route. */
let lookalike: TenantWithEntity;
const definitionOf = new Map<string, string>();

async function writeAs<T>(
  org: TenantWithEntity,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `SELECT set_config('bos.actor_kind', 'system', true),
              set_config('bos.actor_id', 'timesheet-route-migration-test', true),
              set_config('bos.correlation_id', $1, true),
              set_config('bos.tenant_id', $2, true),
              set_config('bos.organization_id', $3, true)`,
      [randomUUID(), org.tenantId, org.organizationId],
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

/** A timesheet_entry definition whose published version 1 holds `body`. */
async function seedRoute(
  org: TenantWithEntity,
  body: unknown,
  key = 'timesheet_entry',
  documentType = 'timesheet_entry',
): Promise<void> {
  await writeAs(org, async (client) => {
    const def = await client.query<{ id: string }>(
      `INSERT INTO app.workflow_definitions (tenant_id, organization_id, key, name, document_type)
       VALUES ($1, $2, $3, 'Timesheet entry', $4) RETURNING id`,
      [org.tenantId, org.organizationId, key, documentType],
    );
    const id = def.rows[0]!.id;
    const version = await client.query<{ id: string }>(
      `INSERT INTO app.workflow_versions (tenant_id, organization_id, definition_id, version, status, spec, published_at)
       VALUES ($1, $2, $3, 1, 'published', $4::jsonb, now()) RETURNING id`,
      [org.tenantId, org.organizationId, id, JSON.stringify(body)],
    );
    await client.query(
      'UPDATE app.workflow_definitions SET current_version_id = $1 WHERE id = $2',
      [version.rows[0]!.id, id],
    );
    definitionOf.set(org.tenantId, id);
  });
}

async function versionsOf(org: TenantWithEntity) {
  const { rows } = await pool.query<{
    version: number;
    status: string;
    spec: unknown;
    current: boolean;
  }>(
    `SELECT v.version, v.status, v.spec, (d.current_version_id = v.id) AS current
       FROM app.workflow_versions v JOIN app.workflow_definitions d ON d.id = v.definition_id
      WHERE d.tenant_id = $1 ORDER BY v.version`,
    [org.tenantId],
  );
  return rows;
}

async function keptRows(org: TenantWithEntity) {
  const { rows } = await pool.query<{
    entity_type: string;
    entity_id: string;
    actor_id: string;
  }>(
    `SELECT entity_type, entity_id, actor_id FROM audit.audit_events
      WHERE tenant_id = $1 AND action = 'timesheets.route.kept'`,
    [org.tenantId],
  );
  return rows;
}

/** Runs every statement of 0415 again as one transaction, the way the runner does. */
async function runAgain(): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const statement of sql0415) await client.query(statement);
    await client.query('COMMIT');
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

  folder = await mkdtemp(join(tmpdir(), 'bos-before-0415-'));
  await mkdir(join(folder, 'meta'));
  const before = journal.entries.slice(0, index);
  await writeFile(
    join(folder, 'meta/_journal.json'),
    JSON.stringify({ ...journal, entries: before }),
  );
  for (const entry of before) {
    await copyFile(join(MIGRATIONS_FOLDER, `${entry.tag}.sql`), join(folder, `${entry.tag}.sql`));
  }
  sql0415 = (await readFile(join(MIGRATIONS_FOLDER, `${TAG}.sql`), 'utf8')).split(
    '--> statement-breakpoint',
  );

  testDb = await createTestDatabase({ migrated: false });
  const url = testDb.ownerUrl;
  pool = new Pool({ connectionString: url, max: 2 });
  await runMigrations(url, folder);

  shipped = await createTenantWithEntity(pool);
  edited = await createTenantWithEntity(pool);
  none = await createTenantWithEntity(pool);
  await seedRoute(shipped, V_OLD);
  await seedRoute(edited, spec({ ...V1_LINE, reason: 'Our own text' }));
  customKey = await createTenantWithEntity(pool);
  lookalike = await createTenantWithEntity(pool);
  await seedRoute(customKey, V_OLD, 'custom_timesheet');
  await seedRoute(
    lookalike,
    { documentType: 'other', steps: [], rules: [] },
    'timesheet_entry',
    'other',
  );

  // Extend the before folder through 0415 only, so no later migration touches these rows.
  await writeFile(
    join(folder, 'meta/_journal.json'),
    JSON.stringify({ ...journal, entries: journal.entries.slice(0, index + 1) }),
  );
  await copyFile(join(MIGRATIONS_FOLDER, `${TAG}.sql`), join(folder, `${TAG}.sql`));
  await runMigrations(url, folder);
}, 180_000);

afterAll(async () => {
  await pool?.end();
  await testDb?.drop();
  if (folder !== undefined) await rm(folder, { recursive: true, force: true });
});

describe('0415 timesheet route on the reporting line', () => {
  it('M1 moves an entity still on version 1 to version 2 and retires version 1', async () => {
    const versions = await versionsOf(shipped);
    expect(versions).toHaveLength(2);
    expect(versions[0]).toMatchObject({ version: 1, status: 'retired', current: false });
    expect(versions[1]).toMatchObject({ version: 2, status: 'published', current: true });
    expect(versions[1]!.spec).toEqual(V_NEW);
  });

  it('M2 keeps an edited route and writes one audit row for it', async () => {
    const versions = await versionsOf(edited);
    expect(versions).toHaveLength(1);
    expect(versions[0]).toMatchObject({ version: 1, status: 'published', current: true });
    expect((versions[0]!.spec as { steps: { reason: string }[] }).steps[0]!.reason).toBe(
      'Our own text',
    );
    expect(await keptRows(edited)).toEqual([
      {
        entity_type: 'workflow_definitions',
        entity_id: definitionOf.get(edited.tenantId),
        actor_id: 'system:migration-0415',
      },
    ]);
    expect(await keptRows(shipped)).toEqual([]);
  });

  it('M3 creates nothing for an entity without a timesheet workflow', async () => {
    expect(await versionsOf(none)).toEqual([]);
    const { rows } = await pool.query(
      `SELECT 1 FROM app.workflow_definitions WHERE tenant_id = $1 AND key = 'timesheet_entry'`,
      [none.tenantId],
    );
    expect(rows).toHaveLength(0);
  });

  it('M5 finds the route by document type, not by key', async () => {
    const moved = await versionsOf(customKey);
    expect(moved).toHaveLength(2);
    expect(moved[1]).toMatchObject({ version: 2, status: 'published', current: true });
    const untouched = await versionsOf(lookalike);
    expect(untouched).toHaveLength(1);
    expect(untouched[0]).toMatchObject({ version: 1, status: 'published' });
    expect(await keptRows(lookalike)).toEqual([]);
  });

  it('M4 running the statements again changes nothing', async () => {
    await runAgain();
    expect(await versionsOf(shipped)).toHaveLength(2);
    expect(await versionsOf(edited)).toHaveLength(1);
    expect(await keptRows(edited)).toHaveLength(1);
  });
});
