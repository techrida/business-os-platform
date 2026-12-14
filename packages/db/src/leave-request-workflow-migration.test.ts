import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { MIGRATIONS_FOLDER, runMigrations } from './migrate.js';
import { createTenantWithEntity, type TenantWithEntity } from './testing/fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

const TAG = '0436_leave_request_workflow';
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
let migrationSql: string;
let statements: string[];
let withWorkflow: TenantWithEntity;
let withoutWorkflow: TenantWithEntity;

async function seedWorkflowEntity(): Promise<TenantWithEntity> {
  const entity = await createTenantWithEntity(pool);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `SELECT set_config('bos.actor_kind', 'system', true),
              set_config('bos.actor_id', 'system:h12-workflow-test', true),
              set_config('bos.correlation_id', $1, true),
              set_config('bos.organization_id', $2, true)`,
      [randomUUID(), entity.organizationId],
    );
    await client.query(
      `INSERT INTO app.workflow_definitions (tenant_id, organization_id, key, name, document_type)
       VALUES ($1, $2, 'existing_test_workflow', 'Existing test workflow', 'existing_test_workflow')`,
      [entity.tenantId, entity.organizationId],
    );
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
  return entity;
}

async function runStatementsAgain(): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const statement of statements) {
      if (statement.trim() !== '') await client.query(statement);
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function definitions(entity: TenantWithEntity): Promise<{ count: number; spec: unknown }> {
  const { rows } = await pool.query<{ count: string; spec: unknown }>(
    `SELECT count(*)::text AS count, (array_agg(v.spec))[1] AS spec
       FROM app.workflow_definitions d
       LEFT JOIN app.workflow_versions v ON v.id = d.current_version_id
      WHERE d.tenant_id = $1 AND d.organization_id = $2 AND d.document_type = 'leave_request'`,
    [entity.tenantId, entity.organizationId],
  );
  return { count: Number(rows[0]?.count ?? 0), spec: rows[0]?.spec ?? null };
}

beforeAll(async () => {
  const journal = JSON.parse(
    await readFile(join(MIGRATIONS_FOLDER, 'meta/_journal.json'), 'utf8'),
  ) as Journal;
  const index = journal.entries.findIndex((entry) => entry.tag === TAG);
  expect(index, `${TAG} is journaled`).toBeGreaterThan(0);
  folder = await mkdtemp(join(tmpdir(), 'bos-before-h12-workflow-'));
  await mkdir(join(folder, 'meta'));
  const before = journal.entries.slice(0, index);
  await writeFile(
    join(folder, 'meta/_journal.json'),
    JSON.stringify({ ...journal, entries: before }),
  );
  for (const entry of before) {
    await copyFile(join(MIGRATIONS_FOLDER, `${entry.tag}.sql`), join(folder, `${entry.tag}.sql`));
  }
  migrationSql = await readFile(join(MIGRATIONS_FOLDER, `${TAG}.sql`), 'utf8');
  statements = migrationSql.split('--> statement-breakpoint');
  testDb = await createTestDatabase({ migrated: false });
  pool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  await runMigrations(testDb.ownerUrl, folder);
  withWorkflow = await seedWorkflowEntity();
  withoutWorkflow = await createTenantWithEntity(pool);
  await writeFile(
    join(folder, 'meta/_journal.json'),
    JSON.stringify({ ...journal, entries: [...before, journal.entries[index]!] }),
  );
  await copyFile(join(MIGRATIONS_FOLDER, `${TAG}.sql`), join(folder, `${TAG}.sql`));
  await runMigrations(testDb.ownerUrl, folder);
}, 180_000);

afterAll(async () => {
  await pool?.end();
  await testDb?.drop();
  if (folder !== undefined) await rm(folder, { recursive: true, force: true });
});

describe('0436 leave request workflow migration', () => {
  it('publishes v1 of the leave request route once, only where workflows exist', async () => {
    const a = await definitions(withWorkflow);
    const b = await definitions(withoutWorkflow);
    expect(a.count).toBe(1);
    expect(a.spec).toMatchObject({
      documentType: 'leave_request',
      steps: [{ id: 'line_manager' }, { id: 'hr' }],
    });
    expect(b.count).toBe(0);
    const countBefore = a.count + b.count;
    await runStatementsAgain();
    await runStatementsAgain();
    const aAfter = await definitions(withWorkflow);
    const bAfter = await definitions(withoutWorkflow);
    expect(aAfter.count + bAfter.count).toBe(countBefore);
    expect(aAfter.spec).toEqual(a.spec);
  });
});
