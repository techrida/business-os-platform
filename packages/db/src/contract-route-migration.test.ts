// Migration 0960 (P7 unit C15, the contract approval route) on real Postgres: an entity that already has workflows
// gets one contract_version definition with v1 published as its current version, audited as system:migration-0960;
// an entity that already has the definition and an entity with no workflows are left alone; and running the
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

const ACTOR = 'system:migration-0960';
const SQL_FILE = join(MIGRATIONS_FOLDER, '0960_contract_version_route.sql');

let testDb: TestDatabase;

beforeAll(async () => {
  testDb = await createTestDatabase({ migrated: false });
});

afterAll(async () => {
  await testDb?.drop();
});

/** Migrates to the last migration before 0960: the journal is cut by file number. */
async function migrateBefore0960(url: string): Promise<void> {
  const folder = mkdtempSync(join(tmpdir(), 'bos-pre-0960-'));
  try {
    cpSync(MIGRATIONS_FOLDER, folder, { recursive: true });
    const journalPath = join(folder, 'meta', '_journal.json');
    const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as {
      entries: { tag: string }[];
    };
    journal.entries = journal.entries.filter((e) => Number(e.tag.slice(0, 4)) < 960);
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
  scope: { tenantId: string; organizationId: string },
  fn: (c: PoolClient) => Promise<T>,
): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const settings: Record<string, string> = {
      'bos.tenant_id': scope.tenantId,
      'bos.organization_id': scope.organizationId,
      'bos.actor_kind': 'system',
      'bos.actor_id': 'contract-route-migration-test',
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

/** A workflow with its versions in order; the last one is published and current, the earlier ones retired. */
async function seedWorkflow(
  pool: Pool,
  t: { tenantId: string; organizationId: string },
  key: string,
  specs: unknown[],
): Promise<string> {
  return inTx(pool, t, async (c) => {
    const { rows } = await c.query<{ id: string }>(
      `INSERT INTO app.workflow_definitions (tenant_id, organization_id, key, name, document_type)
       VALUES ($1, $2, $3, $3, $3) RETURNING id`,
      [t.tenantId, t.organizationId, key],
    );
    const definitionId = rows[0]!.id;
    let current = '';
    for (const [i, spec] of specs.entries()) {
      const last = i === specs.length - 1;
      const v = await c.query<{ id: string }>(
        `INSERT INTO app.workflow_versions
           (tenant_id, organization_id, definition_id, version, status, spec, published_at, published_by)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb, now(), NULL) RETURNING id`,
        [
          t.tenantId,
          t.organizationId,
          definitionId,
          i + 1,
          last ? 'published' : 'retired',
          JSON.stringify(spec),
        ],
      );
      current = v.rows[0]!.id;
    }
    await c.query('UPDATE app.workflow_definitions SET current_version_id = $1 WHERE id = $2', [
      current,
      definitionId,
    ]);
    return definitionId;
  });
}

/** The migration's statements, run again in one transaction as the migrator runs them. */
async function rerun0110(pool: Pool): Promise<void> {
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

/** The migration's statements, run again in one transaction as the migrator runs them. */
async function rerun0960(pool: Pool): Promise<void> {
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

/** The v_spec literal of the migration, as the database stores it. */
function migrationSpec(): unknown {
  const match = /v_spec jsonb := '([^']+)'::jsonb;/.exec(readFileSync(SQL_FILE, 'utf8'));
  if (!match) throw new Error('v_spec not found in 0960');
  return JSON.parse(match[1]!);
}

interface RouteRow {
  definitionId: string;
  currentVersionId: string | null;
  version: number;
  status: string;
  spec: unknown;
}

async function routesOf(
  pool: Pool,
  t: { tenantId: string; organizationId: string },
): Promise<RouteRow[]> {
  const { rows } = await pool.query<RouteRow>(
    `SELECT d.id AS "definitionId", d.current_version_id AS "currentVersionId", v.version, v.status, v.spec
     FROM app.workflow_definitions d JOIN app.workflow_versions v ON v.definition_id = d.id
     WHERE d.tenant_id = $1 AND d.organization_id = $2 AND d.key = 'contract_version' ORDER BY v.version`,
    [t.tenantId, t.organizationId],
  );
  return rows;
}

describe('0960 contract approval route', () => {
  it('0960 adds the contract route once per entity that has workflows', async () => {
    const url = testDb.ownerUrl;
    await migrateBefore0960(url);
    const pool = new Pool({ connectionString: url, max: 2 });
    try {
      // A: has a workflow (the memo route), no contract route.
      const a = await createTenantWithEntity(pool);
      await seedWorkflow(pool, a, 'test_memo', [{ documentType: 'test_memo' }]);
      // B: has a workflow and already a contract_version definition of its own.
      const b = await createTenantWithEntity(pool);
      await seedWorkflow(pool, b, 'test_memo', [{ documentType: 'test_memo' }]);
      const ownSpec = { documentType: 'contract_version', steps: [], rules: [] };
      await seedWorkflow(pool, b, 'contract_version', [ownSpec]);
      // C: no workflow at all.
      const c = await createTenantWithEntity(pool);

      await runMigrations(url);

      const aRoutes = await routesOf(pool, a);
      expect(aRoutes).toHaveLength(1);
      expect(aRoutes[0]).toMatchObject({ version: 1, status: 'published' });
      expect(aRoutes[0]!.currentVersionId).not.toBeNull();
      expect(aRoutes[0]!.spec).toEqual(migrationSpec());

      const bRoutes = await routesOf(pool, b);
      expect(bRoutes).toHaveLength(1);
      expect(bRoutes[0]!.spec).toEqual(ownSpec);

      expect(await routesOf(pool, c)).toEqual([]);

      const audited = await pool.query<{ tenant_id: string }>(
        `SELECT DISTINCT tenant_id FROM audit.audit_events
         WHERE actor_id = $1 AND entity_type IN ('workflow_versions', 'workflow_definitions')`,
        [ACTOR],
      );
      expect(audited.rows.map((r) => r.tenant_id)).toEqual([a.tenantId]);

      await rerun0960(pool);
      expect(await routesOf(pool, a)).toEqual(aRoutes);
      expect(await routesOf(pool, b)).toEqual(bRoutes);
      expect(await routesOf(pool, c)).toEqual([]);
    } finally {
      await pool.end();
    }
  });
});
