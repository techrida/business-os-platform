// Migration 0636 (P7 unit F19) on real Postgres, against entities with workflows, without workflows, and with their
// own bank_reconciliation workflow. It migrates each test database through 0636 only.
// Run with: pnpm --filter @bos/db exec vitest run src/bank-reconciliation-workflow-migration.test.ts
import { randomUUID } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createDb } from './client.js';
import { MIGRATIONS_FOLDER } from './migrate.js';
import { createTenantWithEntity, type TenantWithEntity } from './testing/fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

const TAG = '0636_bank_reconciliation_workflow';
type Scope = Pick<TenantWithEntity, 'tenantId' | 'organizationId'>;

/** Migrates through the migrations whose number passes `keep`. */
async function migrateWhere(url: string, keep: (number: number) => boolean): Promise<void> {
  const folder = mkdtempSync(join(tmpdir(), 'bos-f19-workflow-'));
  try {
    cpSync(MIGRATIONS_FOLDER, folder, { recursive: true });
    const journalPath = join(folder, 'meta', '_journal.json');
    const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as {
      entries: { tag: string }[];
    };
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

async function inTx<T>(
  pool: Pool,
  scope: Scope,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const settings: Record<string, string> = {
      'bos.tenant_id': scope.tenantId,
      'bos.organization_id': scope.organizationId,
      'bos.actor_kind': 'system',
      'bos.actor_id': 'bank-reconciliation-workflow-migration-test',
      'bos.correlation_id': randomUUID(),
      'bos.ip': '',
      'bos.user_agent': '',
    };
    for (const [key, value] of Object.entries(settings)) {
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

async function seedWorkflow(t: Scope, key: string, name: string): Promise<void> {
  await inTx(pool, t, async (client) => {
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO app.workflow_definitions (tenant_id, organization_id, key, name, document_type)
       VALUES ($1, $2, $3, $4, $3) RETURNING id`,
      [t.tenantId, t.organizationId, key, name],
    );
    const definitionId = rows[0]!.id;
    const spec = { documentType: key, steps: [], rules: [], distinctApprovers: true };
    const version = await client.query<{ id: string }>(
      `INSERT INTO app.workflow_versions
         (tenant_id, organization_id, definition_id, version, status, spec, published_at, published_by)
       VALUES ($1, $2, $3, 1, 'published', $4::jsonb, now(), NULL) RETURNING id`,
      [t.tenantId, t.organizationId, definitionId, JSON.stringify(spec)],
    );
    await client.query(
      'UPDATE app.workflow_definitions SET current_version_id = $1 WHERE id = $2',
      [version.rows[0]!.id, definitionId],
    );
  });
}

interface PublishedRow {
  name: string;
  document_type: string;
  version: number;
  status: string;
  spec: { documentType: string; steps: { role: string }[] };
  current: boolean;
}

async function published(t: Scope): Promise<PublishedRow[]> {
  const { rows } = await pool.query<PublishedRow>(
    `SELECT d.name, d.document_type, v.version, v.status, v.spec, d.current_version_id = v.id AS current
       FROM app.workflow_definitions d
       JOIN app.workflow_versions v ON v.definition_id = d.id
      WHERE d.tenant_id = $1 AND d.organization_id = $2 AND d.key = 'bank_reconciliation'
      ORDER BY v.version`,
    [t.tenantId, t.organizationId],
  );
  return rows;
}

async function definitionCount(t: Scope): Promise<number> {
  const { rows } = await pool.query<{ count: number }>(
    `SELECT count(*)::int AS count FROM app.workflow_definitions
      WHERE tenant_id = $1 AND organization_id = $2`,
    [t.tenantId, t.organizationId],
  );
  return rows[0]!.count;
}

async function rerun(file: string): Promise<void> {
  const statements = readFileSync(join(MIGRATIONS_FOLDER, file), 'utf8').split(
    '--> statement-breakpoint',
  );
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const statement of statements) await client.query(statement);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

let testDb: TestDatabase;
let pool: Pool;
let withWorkflows: TenantWithEntity;
let withoutWorkflows: TenantWithEntity;
let alreadyPublished: TenantWithEntity;

beforeAll(async () => {
  testDb = await createTestDatabase({ migrated: false });
  const migrationNumber = Number(TAG.slice(0, 4));
  await migrateWhere(testDb.ownerUrl, (number) => number < migrationNumber);
  pool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });

  withWorkflows = await createTenantWithEntity(pool);
  await seedWorkflow(withWorkflows, 'test_memo', 'Memo approval');
  withoutWorkflows = await createTenantWithEntity(pool);
  alreadyPublished = await createTenantWithEntity(pool);
  await seedWorkflow(
    alreadyPublished,
    'bank_reconciliation',
    'Our own bank reconciliation approval',
  );

  await migrateWhere(testDb.ownerUrl, (number) => number <= migrationNumber);
}, 180_000);

afterAll(async () => {
  await pool?.end();
  await testDb?.drop();
});

describe('0636 bank reconciliation workflow migration', () => {
  it('M1 publishes bank_reconciliation for an entity with workflows', async () => {
    const rows = await published(withWorkflows);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      name: 'Bank reconciliation approval',
      document_type: 'bank_reconciliation',
      version: 1,
      status: 'published',
      current: true,
    });
    expect(rows[0]?.spec.documentType).toBe('bank_reconciliation');
    expect(rows[0]?.spec.steps.map((step) => step.role)).toEqual(['finance']);
  });

  it('M2 leaves an entity without workflows or with the workflow alone', async () => {
    expect(await definitionCount(withoutWorkflows)).toBe(0);
    expect((await published(alreadyPublished)).map((row) => row.name)).toEqual([
      'Our own bank reconciliation approval',
    ]);
    expect(await definitionCount(alreadyPublished)).toBe(1);

    const before = await definitionCount(withWorkflows);
    await rerun(`${TAG}.sql`);
    expect(await definitionCount(withWorkflows)).toBe(before);
    expect(await published(withWorkflows)).toHaveLength(1);
    expect(await definitionCount(withoutWorkflows)).toBe(0);
  });
});
