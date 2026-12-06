// Migration 0317 (X-C28, follow-up memos#5) on real Postgres: the memo approval route that still carries the seeded
// name "Test memo approval" is renamed "Memo approval", keeping its key, document type and versions, audited as
// system:migration-0317; a memo route someone renamed, and every other route, are untouched; and running the
// migration's SQL again changes nothing.
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createDb } from './client.js';
import { MIGRATIONS_FOLDER, runMigrations } from './migrate.js';
import { createTenantWithEntity } from './testing/fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

const ACTOR = 'system:migration-0317';
const SQL_FILE = join(MIGRATIONS_FOLDER, '0317_memo_workflow_name.sql');
const OLD_NAME = 'Test memo approval';
const NEW_NAME = 'Memo approval';

type Scope = { tenantId: string; organizationId: string };

let testDb: TestDatabase;
let pool: Pool;
let a: Scope;
let b: Scope;
let aMemo: string;
let aMemoVersion: string;
let aQuotation: string;
let bMemo: string;

/** Migrates to the last migration before 0317: the journal is cut by file number. */
async function migrateBefore0317(url: string): Promise<void> {
  const folder = mkdtempSync(join(tmpdir(), 'bos-pre-0317-'));
  try {
    cpSync(MIGRATIONS_FOLDER, folder, { recursive: true });
    const journalPath = join(folder, 'meta', '_journal.json');
    const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as {
      entries: { tag: string }[];
    };
    journal.entries = journal.entries.filter((e) => Number(e.tag.slice(0, 4)) < 317);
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
      'bos.actor_id': 'memo-workflow-name-migration-test',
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
async function seedWorkflow(
  pool: Pool,
  t: Scope,
  key: string,
  name: string,
): Promise<{ definitionId: string; versionId: string }> {
  return inTx(pool, t, async (c) => {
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
    const versionId = v.rows[0]!.id;
    await c.query('UPDATE app.workflow_definitions SET current_version_id = $1 WHERE id = $2', [
      versionId,
      definitionId,
    ]);
    return { definitionId, versionId };
  });
}

interface DefinitionRow {
  name: string;
  key: string;
  document_type: string;
  current_version_id: string;
}

async function definition(id: string): Promise<DefinitionRow> {
  const { rows } = await pool.query<DefinitionRow>(
    `SELECT name, key, document_type, current_version_id FROM app.workflow_definitions WHERE id = $1`,
    [id],
  );
  return rows[0]!;
}

async function auditCount(): Promise<number> {
  const { rows } = await pool.query<{ n: string }>(
    `SELECT count(*) AS n FROM audit.audit_events WHERE actor_id = $1`,
    [ACTOR],
  );
  return Number(rows[0]!.n);
}

/** The migration's statements, run again in one transaction as the migrator runs them. */
async function rerun0317(): Promise<void> {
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
  await migrateBefore0317(url);
  pool = new Pool({ connectionString: url, max: 2 });
  // A: the seeded memo route, and another route that happens to carry the old memo name.
  a = await createTenantWithEntity(pool);
  const memo = await seedWorkflow(pool, a, 'test_memo', OLD_NAME);
  aMemo = memo.definitionId;
  aMemoVersion = memo.versionId;
  aQuotation = (await seedWorkflow(pool, a, 'quotation_version', OLD_NAME)).definitionId;
  // B: someone already gave the memo route their own name.
  b = await createTenantWithEntity(pool);
  bMemo = (await seedWorkflow(pool, b, 'test_memo', 'Internal memo')).definitionId;

  await runMigrations(url);
});

afterAll(async () => {
  await pool?.end();
  await testDb?.drop();
});

describe('0317 memo workflow name', () => {
  it('renames the seeded memo route and keeps its key, type, current version and versions', async () => {
    expect(await definition(aMemo)).toEqual({
      name: NEW_NAME,
      key: 'test_memo',
      document_type: 'test_memo',
      current_version_id: aMemoVersion,
    });
    const { rows } = await pool.query<{ status: string }>(
      `SELECT status FROM app.workflow_versions WHERE definition_id = $1`,
      [aMemo],
    );
    expect(rows.map((r) => r.status)).toEqual(['published']);
  });

  it('keeps a memo route someone named differently, and every other route', async () => {
    expect((await definition(bMemo)).name).toBe('Internal memo');
    expect((await definition(aQuotation)).name).toBe(OLD_NAME);
  });

  it('writes the rename to the audit trail as system:migration-0317, for the renamed entity only', async () => {
    const { rows } = await pool.query<{ tenant_id: string }>(
      `SELECT DISTINCT tenant_id FROM audit.audit_events
       WHERE actor_id = $1 AND entity_type = 'workflow_definitions'`,
      [ACTOR],
    );
    expect(rows.map((r) => r.tenant_id)).toEqual([a.tenantId]);
  });

  it('changes nothing when it runs again', async () => {
    const before = await auditCount();
    await rerun0317();
    expect((await definition(aMemo)).name).toBe(NEW_NAME);
    expect(await auditCount()).toBe(before);
  });
});
