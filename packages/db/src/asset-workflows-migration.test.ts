// Migration 0626 publishes the two F24 asset workflows once per entity.
// Run with: pnpm --filter @bos/db exec vitest run src/asset-workflows-migration.test.ts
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

async function migrateWhere(url: string, keep: (number: number) => boolean): Promise<void> {
  const folder = mkdtempSync(join(tmpdir(), 'bos-f24-workflows-'));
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
      'bos.actor_id': 'asset-workflows-migration-test',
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

async function rerun(pool: Pool): Promise<void> {
  const statements = readFileSync(
    join(MIGRATIONS_FOLDER, '0626_asset_workflows.sql'),
    'utf8',
  ).split('--> statement-breakpoint');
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

interface PublishedRow {
  key: string;
  name: string;
  document_type: string;
  version: number;
  status: string;
  spec: { documentType: string; steps: { role: string }[] };
  current: boolean;
}

describe('0626 publishes the asset workflows once per entity', () => {
  let testDb: TestDatabase;
  let pool: Pool;
  let withWorkflows: Scope;
  let withoutWorkflows: Scope;
  let withRunOnly: Scope;
  let withDisposalOnly: Scope;

  async function seedWorkflow(scope: Scope, key: string, name: string): Promise<void> {
    await inTx(pool, scope, async (client) => {
      const { rows } = await client.query<{ id: string }>(
        `INSERT INTO app.workflow_definitions (tenant_id, organization_id, key, name, document_type)
         VALUES ($1, $2, $3, $4, $3) RETURNING id`,
        [scope.tenantId, scope.organizationId, key, name],
      );
      const definitionId = rows[0]!.id;
      const spec = { documentType: key, steps: [], rules: [], distinctApprovers: true };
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

  async function published(scope: Scope): Promise<PublishedRow[]> {
    const { rows } = await pool.query<PublishedRow>(
      `SELECT d.key, d.name, d.document_type, v.version, v.status, v.spec,
              d.current_version_id = v.id AS current
         FROM app.workflow_definitions d
         JOIN app.workflow_versions v ON v.definition_id = d.id
        WHERE d.tenant_id = $1 AND d.organization_id = $2
          AND d.key = ANY($3::text[])
        ORDER BY d.key, v.version`,
      [scope.tenantId, scope.organizationId, ['asset_depreciation_run', 'asset_disposal']],
    );
    return rows;
  }

  async function definitionCount(scope: Scope): Promise<number> {
    const { rows } = await pool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM app.workflow_definitions
        WHERE tenant_id = $1 AND organization_id = $2`,
      [scope.tenantId, scope.organizationId],
    );
    return rows[0]!.n;
  }

  beforeAll(async () => {
    testDb = await createTestDatabase({ migrated: false });
    const url = testDb.ownerUrl;
    await migrateWhere(url, (number) => number < 626);
    pool = new Pool({ connectionString: url, max: 2 });
    withWorkflows = await createTenantWithEntity(pool);
    await seedWorkflow(withWorkflows, 'test_memo', 'Memo approval');
    withoutWorkflows = await createTenantWithEntity(pool);
    withRunOnly = await createTenantWithEntity(pool);
    await seedWorkflow(withRunOnly, 'asset_depreciation_run', 'Our depreciation workflow');
    withDisposalOnly = await createTenantWithEntity(pool);
    await seedWorkflow(withDisposalOnly, 'asset_disposal', 'Our disposal workflow');
    await migrateWhere(url, (number) => number <= 626);
  });

  afterAll(async () => {
    await pool?.end();
    await testDb?.drop();
  });

  it('0626 publishes both workflows for an entity with workflows', async () => {
    const rows = await published(withWorkflows);
    expect(rows).toHaveLength(2);
    expect(rows).toMatchObject([
      {
        key: 'asset_depreciation_run',
        name: 'Depreciation run',
        document_type: 'asset_depreciation_run',
        version: 1,
        status: 'published',
        current: true,
      },
      {
        key: 'asset_disposal',
        name: 'Asset disposal',
        document_type: 'asset_disposal',
        version: 1,
        status: 'published',
        current: true,
      },
    ]);
    expect(rows.map((row) => row.spec.documentType)).toEqual([
      'asset_depreciation_run',
      'asset_disposal',
    ]);
    expect(rows.map((row) => row.spec.steps.map((step) => step.role))).toEqual([
      ['finance'],
      ['finance', 'management'],
    ]);
  });

  it('0626 leaves entities without workflows or with their own workflow alone and is idempotent', async () => {
    expect(await definitionCount(withoutWorkflows)).toBe(0);
    expect(await definitionCount(withRunOnly)).toBe(2);
    expect((await published(withRunOnly)).map((row) => row.name)).toEqual([
      'Our depreciation workflow',
      'Asset disposal',
    ]);
    expect(await definitionCount(withDisposalOnly)).toBe(2);
    expect((await published(withDisposalOnly)).map((row) => row.name)).toEqual([
      'Depreciation run',
      'Our disposal workflow',
    ]);

    await rerun(pool);
    expect(await definitionCount(withWorkflows)).toBe(3);
    expect(await published(withWorkflows)).toHaveLength(2);
    expect(await definitionCount(withoutWorkflows)).toBe(0);
    expect(await definitionCount(withRunOnly)).toBe(2);
    expect(await definitionCount(withDisposalOnly)).toBe(2);
  });
});
