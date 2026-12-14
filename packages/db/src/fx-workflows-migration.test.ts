// Migration 0622 publishes both F22 workflows once per entity and preserves custom definitions.
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  FX_RATE_CORRECTION_WORKFLOW_SPEC,
  FX_REVALUATION_WORKFLOW_SPEC,
} from '../../../tools/seed-zitadel/src/workflow-specs.js';
import { createDb } from './client.js';
import { MIGRATIONS_FOLDER } from './migrate.js';
import { createTenantWithEntity, type TenantWithEntity } from './testing/fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

const MIGRATION = 622;
const ACTOR = 'system:migration-0622';
const SQL_FILE = join(MIGRATIONS_FOLDER, '0622_fx_workflows.sql');
const WORKFLOWS = [
  {
    key: 'fx_rate_correction',
    name: 'Exchange rate correction',
    spec: FX_RATE_CORRECTION_WORKFLOW_SPEC,
  },
  { key: 'fx_revaluation', name: 'Currency revaluation', spec: FX_REVALUATION_WORKFLOW_SPEC },
] as const;

type Scope = TenantWithEntity;

interface WorkflowRow {
  key: string;
  name: string;
  document_type: string;
  version: number;
  status: string;
  spec: unknown;
  current: boolean;
}

let testDb: TestDatabase;
let pool: Pool;
let withWorkflows: Scope;
let withoutWorkflows: Scope;
let alreadyPublishedCorrection: Scope;
let alreadyPublishedRevaluation: Scope;

/** Migrates through the migrations whose file number passes `keep`. */
async function migrateWhere(url: string, keep: (number: number) => boolean): Promise<void> {
  const folder = mkdtempSync(join(tmpdir(), 'bos-0622-'));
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

async function inTx<T>(scope: Scope, fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const [key, value] of Object.entries({
      'bos.tenant_id': scope.tenantId,
      'bos.organization_id': scope.organizationId,
      'bos.actor_kind': 'system',
      'bos.actor_id': 'fx-workflows-migration-test',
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
    const definitionId = rows[0]?.id;
    if (definitionId === undefined) throw new Error(`workflow ${key} insert returned no row`);
    const version = await client.query<{ id: string }>(
      `INSERT INTO app.workflow_versions
         (tenant_id, organization_id, definition_id, version, status, spec, published_at, published_by)
       VALUES ($1, $2, $3, 1, 'published', $4::jsonb, now(), NULL) RETURNING id`,
      [scope.tenantId, scope.organizationId, definitionId, JSON.stringify(spec)],
    );
    const versionId = version.rows[0]?.id;
    if (versionId === undefined) throw new Error(`workflow ${key} version insert returned no row`);
    await client.query(
      'UPDATE app.workflow_definitions SET current_version_id = $1 WHERE id = $2',
      [versionId, definitionId],
    );
  });
}

async function published(scope: Scope, key: string): Promise<WorkflowRow[]> {
  const { rows } = await pool.query<WorkflowRow>(
    `SELECT d.key, d.name, d.document_type, v.version, v.status, v.spec,
            d.current_version_id = v.id AS current
       FROM app.workflow_definitions d
       JOIN app.workflow_versions v ON v.definition_id = d.id
      WHERE d.tenant_id = $1 AND d.organization_id = $2 AND d.key = $3
      ORDER BY v.version`,
    [scope.tenantId, scope.organizationId, key],
  );
  return rows;
}

async function definitionCount(scope: Scope): Promise<number> {
  const { rows } = await pool.query<{ count: number }>(
    `SELECT count(*)::int AS count FROM app.workflow_definitions
      WHERE tenant_id = $1 AND organization_id = $2`,
    [scope.tenantId, scope.organizationId],
  );
  return rows[0]?.count ?? 0;
}

async function rerun0622(): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const statement of readFileSync(SQL_FILE, 'utf8').split('--> statement-breakpoint')) {
      await client.query(statement);
    }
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
  await migrateWhere(testDb.ownerUrl, (number) => number < MIGRATION);
  pool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  withWorkflows = await createTenantWithEntity(pool);
  await seedWorkflow(withWorkflows, 'test_memo', 'Memo approval', {
    documentType: 'test_memo',
    steps: [],
    rules: [],
    distinctApprovers: true,
  });
  withoutWorkflows = await createTenantWithEntity(pool);
  alreadyPublishedCorrection = await createTenantWithEntity(pool);
  await seedWorkflow(
    alreadyPublishedCorrection,
    'fx_rate_correction',
    'Our own rate correction approval',
    {
      documentType: 'fx_rate_correction',
      steps: [],
      rules: [],
      distinctApprovers: true,
    },
  );
  alreadyPublishedRevaluation = await createTenantWithEntity(pool);
  await seedWorkflow(
    alreadyPublishedRevaluation,
    'fx_revaluation',
    'Our own revaluation approval',
    {
      documentType: 'fx_revaluation',
      steps: [],
      rules: [],
      distinctApprovers: true,
    },
  );
  await migrateWhere(testDb.ownerUrl, (number) => number <= MIGRATION);
}, 180_000);

afterAll(async () => {
  await pool?.end();
  await testDb?.drop();
});

describe('0622 publishes the fx workflows once per entity', () => {
  it('publishes both workflows for an entity with workflows', async () => {
    for (const workflow of WORKFLOWS) {
      const rows = await published(withWorkflows, workflow.key);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        key: workflow.key,
        name: workflow.name,
        document_type: workflow.key,
        version: 1,
        status: 'published',
        current: true,
        spec: workflow.spec,
      });
    }
    expect(await definitionCount(withWorkflows)).toBe(3);
    const { rows: audited } = await pool.query<{ tenant_id: string }>(
      `SELECT DISTINCT tenant_id FROM audit.audit_events
        WHERE actor_id = $1 AND entity_type = 'workflow_definitions'`,
      [ACTOR],
    );
    expect(audited.map((row) => row.tenant_id).sort()).toEqual(
      [
        withWorkflows.tenantId,
        alreadyPublishedCorrection.tenantId,
        alreadyPublishedRevaluation.tenantId,
      ].sort(),
    );
  });

  it('leaves empty entities alone, preserves existing fx workflows and is idempotent', async () => {
    expect(await definitionCount(withoutWorkflows)).toBe(0);
    expect(
      (await published(alreadyPublishedCorrection, 'fx_rate_correction')).map((row) => row.name),
    ).toEqual(['Our own rate correction approval']);
    expect(
      (await published(alreadyPublishedRevaluation, 'fx_revaluation')).map((row) => row.name),
    ).toEqual(['Our own revaluation approval']);
    expect(await definitionCount(alreadyPublishedCorrection)).toBe(2);
    expect(await definitionCount(alreadyPublishedRevaluation)).toBe(2);

    await rerun0622();
    expect(await definitionCount(withWorkflows)).toBe(3);
    expect(await definitionCount(withoutWorkflows)).toBe(0);
    expect(await definitionCount(alreadyPublishedCorrection)).toBe(2);
    expect(await definitionCount(alreadyPublishedRevaluation)).toBe(2);
    expect(await published(withWorkflows, 'fx_rate_correction')).toHaveLength(1);
    expect(await published(withWorkflows, 'fx_revaluation')).toHaveLength(1);
    expect(await published(alreadyPublishedCorrection, 'fx_revaluation')).toHaveLength(1);
    expect(await published(alreadyPublishedRevaluation, 'fx_rate_correction')).toHaveLength(1);
  });
});
