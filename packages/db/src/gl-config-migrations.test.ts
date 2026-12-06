// Migrations 0536 and 0537 (P7 unit F04) on real Postgres, each against rows seeded before it runs.
// Run with: pnpm --filter @bos/db exec vitest run src/gl-config-migrations.test.ts
//
// What must hold:
//   * 0536 publishes v1 of the gl_config_change workflow ("Chart of accounts change") for an entity that already has
//     workflows, leaves an entity without workflows or with its own gl_config_change alone, and changes nothing when
//     it runs again.
// Each describe gets its own database, migrated up to the migration before the one it tests, seeded, then migrated
// through that migration only, so later migrations cannot change what it sees.
import { randomUUID } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createDb } from './client.js';
import { MIGRATIONS_FOLDER } from './migrate.js';
import { createTenantWithEntity } from './testing/fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

type Scope = { tenantId: string; organizationId: string };

/** Migrates through the migrations whose number passes `keep`: the journal is cut by file number. */
async function migrateWhere(url: string, keep: (n: number) => boolean): Promise<void> {
  const folder = mkdtempSync(join(tmpdir(), 'bos-f04-'));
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
      'bos.actor_id': 'gl-config-migrations-test',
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

/** A migration's statements, run again in one transaction as the migrator runs them. */
async function rerun(pool: Pool, file: string): Promise<void> {
  const statements = readFileSync(join(MIGRATIONS_FOLDER, file), 'utf8').split(
    '--> statement-breakpoint',
  );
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

describe('0536 publishes once per entity with workflows', () => {
  const KEY = 'gl_config_change';
  let testDb: TestDatabase;
  let pool: Pool;
  let withWorkflows: Scope;
  let withoutWorkflows: Scope;
  let alreadyPublished: Scope;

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
    spec: { documentType: string; steps: { role: string }[] };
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

  beforeAll(async () => {
    testDb = await createTestDatabase({ migrated: false });
    const url = testDb.ownerUrl;
    await migrateWhere(url, (n) => n < 536);
    pool = new Pool({ connectionString: url, max: 2 });
    withWorkflows = await createTenantWithEntity(pool);
    await seedWorkflow(withWorkflows, 'test_memo', 'Memo approval');
    withoutWorkflows = await createTenantWithEntity(pool);
    alreadyPublished = await createTenantWithEntity(pool);
    await seedWorkflow(alreadyPublished, KEY, 'Our own chart approval');
    await migrateWhere(url, (n) => n <= 536);
  });

  afterAll(async () => {
    await pool?.end();
    await testDb?.drop();
  });

  it('0536 publishes gl_config_change for an entity with workflows', async () => {
    const rows = await published(withWorkflows);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      name: 'Chart of accounts change',
      document_type: KEY,
      version: 1,
      status: 'published',
      current: true,
    });
    expect(rows[0]?.spec.documentType).toBe(KEY);
    expect(rows[0]?.spec.steps.map((s) => s.role)).toEqual(['finance']);
    const { rows: audited } = await pool.query<{ tenant_id: string }>(
      `SELECT DISTINCT tenant_id FROM audit.audit_events
        WHERE actor_id = 'system:migration-0536' AND entity_type = 'workflow_definitions'`,
    );
    expect(audited.map((r) => r.tenant_id)).toEqual([withWorkflows.tenantId]);
  });

  it('0536 leaves an entity without workflows or with the workflow alone', async () => {
    expect(await definitionCount(withoutWorkflows)).toBe(0);
    expect((await published(alreadyPublished)).map((r) => r.name)).toEqual([
      'Our own chart approval',
    ]);
    expect(await definitionCount(alreadyPublished)).toBe(1);

    const before = await definitionCount(withWorkflows);
    await rerun(pool, '0536_gl_config_change_workflow.sql');
    expect(await definitionCount(withWorkflows)).toBe(before);
    expect(await published(withWorkflows)).toHaveLength(1);
    expect(await definitionCount(withoutWorkflows)).toBe(0);
  });
});
