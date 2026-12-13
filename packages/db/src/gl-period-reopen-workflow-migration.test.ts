// Migration 0541 publishes the Founder reopen workflow for entities with workflows and preserves custom definitions.
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createDb } from './client.js';
import { MIGRATIONS_FOLDER } from './migrate.js';
import { createTenantWithEntity } from './testing/fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

const MIGRATION = 541;
const KEY = 'gl_period_reopen';
const NAME = 'Period reopen';
type Scope = { tenantId: string; organizationId: string };

let testDb: TestDatabase;
let pool: Pool;
let withWorkflow: Scope;
let withoutWorkflow: Scope;
let customWorkflow: Scope;
let rowsAfterPublish: Awaited<ReturnType<typeof workflows>> = [];

async function migrateWhere(url: string, keep: (n: number) => boolean): Promise<void> {
  const folder = mkdtempSync(join(tmpdir(), 'bos-0541-'));
  try {
    cpSync(MIGRATIONS_FOLDER, folder, { recursive: true });
    const journalPath = join(folder, 'meta', '_journal.json');
    const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as { entries: { tag: string }[] };
    journal.entries = journal.entries.filter((entry) => keep(Number(entry.tag.slice(0, 4))));
    writeFileSync(journalPath, JSON.stringify(journal));
    const { db, close } = createDb(url, { max: 1 });
    try {
      await migrate(db, { migrationsFolder: folder });
    } finally {
      await close();
    }
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

async function inTx<T>(scope: Scope, fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const [key, value] of Object.entries({
      'bos.tenant_id': scope.tenantId,
      'bos.organization_id': scope.organizationId,
      'bos.actor_kind': 'system',
      'bos.actor_id': 'gl-period-reopen-migration-test',
      'bos.correlation_id': randomUUID(),
      'bos.ip': '',
      'bos.user_agent': '',
    })) {
      await client.query('SELECT set_config($1, $2, true)', [key, value]);
    }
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

async function seedWorkflow(scope: Scope, key: string, name: string, spec: unknown): Promise<void> {
  await inTx(scope, async (client) => {
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO app.workflow_definitions (tenant_id, organization_id, key, name, document_type)
       VALUES ($1, $2, $3, $4, $3) RETURNING id`,
      [scope.tenantId, scope.organizationId, key, name],
    );
    const definitionId = rows[0]!.id;
    const version = await client.query<{ id: string }>(
      `INSERT INTO app.workflow_versions
         (tenant_id, organization_id, definition_id, version, status, spec, published_at, published_by)
       VALUES ($1, $2, $3, 1, 'published', $4::jsonb, now(), NULL) RETURNING id`,
      [scope.tenantId, scope.organizationId, definitionId, JSON.stringify(spec)],
    );
    await client.query(
      'UPDATE app.workflow_definitions SET current_version_id = $1 WHERE id = $2',
      [version.rows[0]!.id, definitionId],
    );
  });
}

interface WorkflowRow {
  key: string;
  name: string;
  document_type: string;
  version: number;
  status: string;
  spec: unknown;
  current: boolean;
}

async function workflows(scope: Scope): Promise<WorkflowRow[]> {
  const { rows } = await pool.query<WorkflowRow>(
    `SELECT d.key, d.name, d.document_type, v.version, v.status, v.spec,
            d.current_version_id = v.id AS current
       FROM app.workflow_definitions d
       JOIN app.workflow_versions v ON v.definition_id = d.id
      WHERE d.tenant_id = $1 AND d.organization_id = $2 AND d.key = $3`,
    [scope.tenantId, scope.organizationId, KEY],
  );
  return rows;
}

async function rerunMigration(): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const sql = readFileSync(join(MIGRATIONS_FOLDER, '0541_gl_period_reopen_workflow.sql'), 'utf8');
    for (const statement of sql.split('--> statement-breakpoint')) await client.query(statement);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

beforeAll(async () => {
  testDb = await createTestDatabase({ migrated: false });
  await migrateWhere(testDb.ownerUrl, (n) => n < MIGRATION);
  pool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  withWorkflow = await createTenantWithEntity(pool);
  await seedWorkflow(withWorkflow, 'test_memo', 'Memo approval', {
    documentType: 'test_memo',
    steps: [],
    rules: [],
    distinctApprovers: true,
  });
  withoutWorkflow = await createTenantWithEntity(pool);
  customWorkflow = await createTenantWithEntity(pool);
  await seedWorkflow(customWorkflow, KEY, 'Custom period reopen', {
    documentType: KEY,
    steps: [
      { id: 'finance', kind: 'role', role: 'finance', reason: 'Finance review' },
      { id: 'founder', kind: 'role', role: 'founder', reason: 'Founder approval' },
    ],
    rules: [],
    distinctApprovers: true,
  });
  await migrateWhere(testDb.ownerUrl, (n) => n <= MIGRATION);
  rowsAfterPublish = await workflows(withWorkflow);
}, 180_000);

afterAll(async () => {
  await pool?.end();
  await testDb?.drop();
});

describe('0541 gl_period_reopen workflow publication', () => {
  it('publishes the Founder workflow for an entity with workflows', async () => {
    const rows = await workflows(withWorkflow);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      key: KEY,
      name: NAME,
      document_type: KEY,
      version: 1,
      status: 'published',
      current: true,
    });
    expect(rows[0]?.spec).toEqual({
      documentType: KEY,
      steps: [
        {
          id: 'founder',
          kind: 'role',
          role: 'founder',
          reason: 'The Founder approves reopening a closed accounting period',
        },
      ],
      rules: [],
      distinctApprovers: true,
      sla: { remindAfterHours: 24, escalateAfterHours: 72, escalateTo: { role: 'founder' } },
    });
    const { rows: audited } = await pool.query<{ tenant_id: string }>(
      `SELECT DISTINCT tenant_id FROM audit.audit_events
        WHERE actor_id = 'system:migration-0541' AND entity_type = 'workflow_definitions'`,
    );
    expect(audited.map((row) => row.tenant_id)).toEqual([withWorkflow.tenantId]);
  });

  it('leaves an entity with no workflows and a custom period reopen definition unchanged', async () => {
    const noRows = await pool.query(
      'SELECT 1 FROM app.workflow_definitions WHERE tenant_id = $1 AND organization_id = $2',
      [withoutWorkflow.tenantId, withoutWorkflow.organizationId],
    );
    expect(noRows.rows).toHaveLength(0);
    const before = await workflows(customWorkflow);
    expect(before).toHaveLength(1);
    expect(before[0]?.name).toBe('Custom period reopen');
    expect(
      (before[0]?.spec as { steps: { role: string }[] }).steps.map((step) => step.role),
    ).toEqual(['finance', 'founder']);
    await rerunMigration();
    expect(await workflows(customWorkflow)).toEqual(before);
    expect(await workflows(withWorkflow)).toEqual(rowsAfterPublish);
  });
});
