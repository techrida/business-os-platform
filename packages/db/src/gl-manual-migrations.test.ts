// Migration 0601 (P7 unit F10) on real Postgres: v1 of the gl_manual_journal workflow ("Manual journal approval") is
// published for an entity that already has workflows, audited as system:migration-0601; an entity without workflows,
// and one that already has gl_manual_journal, are left alone; and running the migration's SQL again changes nothing.
// The database is migrated to 0600, seeded, then migrated through 0601 only, so later migrations cannot change what
// this test sees.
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

const ACTOR = 'system:migration-0601';
const SQL_FILE = join(MIGRATIONS_FOLDER, '0601_gl_manual_journal_workflow.sql');
const KEY = 'gl_manual_journal';
const NAME = 'Manual journal approval';

type Scope = { tenantId: string; organizationId: string };

let testDb: TestDatabase;
let pool: Pool;
let withWorkflows: Scope;
let withoutWorkflows: Scope;
let alreadyPublished: Scope;

/** Migrates through the migrations whose number passes `keep`: the journal is cut by file number. */
async function migrateWhere(url: string, keep: (n: number) => boolean): Promise<void> {
  const folder = mkdtempSync(join(tmpdir(), 'bos-0601-'));
  try {
    cpSync(MIGRATIONS_FOLDER, folder, { recursive: true });
    const journalPath = join(folder, 'meta', '_journal.json');
    const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as {
      entries: { tag: string }[];
    };
    journal.entries = journal.entries.filter((e) => keep(Number(e.tag.slice(0, 4))));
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

async function inTx<T>(pool: Pool, scope: Scope, fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const settings: Record<string, string> = {
      'bos.tenant_id': scope.tenantId,
      'bos.organization_id': scope.organizationId,
      'bos.actor_kind': 'system',
      'bos.actor_id': 'gl-manual-journal-workflow-migration-test',
      'bos.correlation_id': randomUUID(),
      'bos.ip': '',
      'bos.user_agent': '',
    };
    for (const [key, value] of Object.entries(settings)) {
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

/** A workflow definition with one published, current version. */
async function seedWorkflow(t: Scope, key: string, name: string): Promise<void> {
  await inTx(pool, t, async (c) => {
    const { rows } = await c.query<{ id: string }>(
      `INSERT INTO app.workflow_definitions (tenant_id, organization_id, key, name, document_type)
       VALUES ($1, $2, $3, $4, $3) RETURNING id`,
      [t.tenantId, t.organizationId, key, name],
    );
    const definitionId = rows[0]!.id;
    const spec = { documentType: key, steps: [], rules: [], distinctApprovers: true };
    const v = await c.query<{ id: string }>(
      `INSERT INTO app.workflow_versions
         (tenant_id, organization_id, definition_id, version, status, spec, published_at, published_by)
       VALUES ($1, $2, $3, 1, 'published', $4::jsonb, now(), NULL) RETURNING id`,
      [t.tenantId, t.organizationId, definitionId, JSON.stringify(spec)],
    );
    await c.query('UPDATE app.workflow_definitions SET current_version_id = $1 WHERE id = $2', [
      v.rows[0]!.id,
      definitionId,
    ]);
  });
}

interface PublishedRow {
  name: string;
  document_type: string;
  version: number;
  status: string;
  spec: { documentType: string; steps: { role: string }[]; rules: unknown[] };
  current: boolean;
}

async function published(t: Scope): Promise<PublishedRow[]> {
  const { rows } = await pool.query<PublishedRow>(
    `SELECT d.name, d.document_type, v.version, v.status, v.spec, d.current_version_id = v.id AS current
       FROM app.workflow_definitions d
       JOIN app.workflow_versions v ON v.definition_id = d.id
      WHERE d.tenant_id = $1 AND d.organization_id = $2 AND d.key = $3
      ORDER BY v.version`,
    [t.tenantId, t.organizationId, KEY],
  );
  return rows;
}

async function definitionCount(t: Scope): Promise<number> {
  const { rows } = await pool.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM app.workflow_definitions WHERE tenant_id = $1 AND organization_id = $2`,
    [t.tenantId, t.organizationId],
  );
  return rows[0]!.n;
}

/** The migration's statements, run again in one transaction as the migrator runs them. */
async function rerun0601(): Promise<void> {
  const statements = readFileSync(SQL_FILE, 'utf8').split('--> statement-breakpoint');
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    for (const statement of statements) await c.query(statement);
    await c.query('COMMIT');
  } catch (error) {
    await c.query('ROLLBACK');
    throw error;
  } finally {
    c.release();
  }
}

beforeAll(async () => {
  testDb = await createTestDatabase({ migrated: false });
  const url = testDb.ownerUrl;
  await migrateWhere(url, (n) => n < 601);
  pool = new Pool({ connectionString: url, max: 2 });
  withWorkflows = await createTenantWithEntity(pool);
  await seedWorkflow(withWorkflows, 'test_memo', 'Memo approval');
  withoutWorkflows = await createTenantWithEntity(pool);
  alreadyPublished = await createTenantWithEntity(pool);
  await seedWorkflow(alreadyPublished, KEY, 'Our own rule approval');
  await migrateWhere(url, (n) => n <= 601);
});

afterAll(async () => {
  await pool?.end();
  await testDb?.drop();
});

describe('0601 publishes once per entity', () => {
  it('0601 publishes gl_manual_journal for an entity with workflows', async () => {
    const rows = await published(withWorkflows);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      name: NAME,
      document_type: KEY,
      version: 1,
      status: 'published',
      current: true,
    });
    expect(rows[0]?.spec.documentType).toBe(KEY);
    expect(rows[0]?.spec.steps.map((s) => s.role)).toEqual(['finance']);
    expect(rows[0]?.spec.rules).toHaveLength(3);
    const { rows: audited } = await pool.query<{ tenant_id: string }>(
      `SELECT DISTINCT tenant_id FROM audit.audit_events
        WHERE actor_id = $1 AND entity_type = 'workflow_definitions'`,
      [ACTOR],
    );
    expect(audited.map((r) => r.tenant_id)).toEqual([withWorkflows.tenantId]);
  });

  it('0601 leaves an entity without workflows or with the workflow alone', async () => {
    expect(await definitionCount(withoutWorkflows)).toBe(0);
    const own = await published(alreadyPublished);
    expect(own.map((r) => r.name)).toEqual(['Our own rule approval']);
    expect(await definitionCount(alreadyPublished)).toBe(1);

    const before = await definitionCount(withWorkflows);
    await rerun0601();
    expect(await definitionCount(withWorkflows)).toBe(before);
    expect(await published(withWorkflows)).toHaveLength(1);
    expect(await definitionCount(withoutWorkflows)).toBe(0);
  });
});
