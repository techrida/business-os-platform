// Migration 0601 (P7 unit F10) on real Postgres: v1 of the gl_manual_journal workflow ("Manual journal approval") is
// published for an entity that already has workflows, audited as system:migration-0601; an entity without workflows,
// and one that already has gl_manual_journal, are left alone; and running the migration's SQL again changes nothing.
// The database is migrated to 0600, seeded, then migrated through 0601 only, so later migrations cannot change what
// this test sees.
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createTenantWithEntity } from './testing/fixtures.js';
import {
  type MigrationScope as Scope,
  migrateWhere,
  publishedWorkflows,
  rerunMigration,
  seedWorkflow,
  workflowDefinitionCount,
} from './testing/migration-harness.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

const ACTOR = 'system:migration-0601';
const SQL_FILE = '0601_gl_manual_journal_workflow.sql';
const KEY = 'gl_manual_journal';
const NAME = 'Manual journal approval';

let testDb: TestDatabase;
let pool: Pool;
let withWorkflows: Scope;
let withoutWorkflows: Scope;
let alreadyPublished: Scope;

const published = (t: Scope) => publishedWorkflows(pool, t, [KEY]);
const definitionCount = (t: Scope) => workflowDefinitionCount(pool, t);

beforeAll(async () => {
  testDb = await createTestDatabase({ migrated: false });
  const url = testDb.ownerUrl;
  await migrateWhere(url, (n) => n < 601, 'bos-0601-');
  pool = new Pool({ connectionString: url, max: 2 });
  withWorkflows = await createTenantWithEntity(pool);
  await seedWorkflow(pool, withWorkflows, 'test_memo', 'Memo approval');
  withoutWorkflows = await createTenantWithEntity(pool);
  alreadyPublished = await createTenantWithEntity(pool);
  await seedWorkflow(pool, alreadyPublished, KEY, 'Our own rule approval');
  await migrateWhere(url, (n) => n <= 601, 'bos-0601-');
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
    const spec = rows[0]?.spec as {
      documentType: string;
      steps: { role: string }[];
      rules: unknown[];
    };
    expect(spec.documentType).toBe(KEY);
    expect(spec.steps.map((s) => s.role)).toEqual(['finance']);
    expect(spec.rules).toHaveLength(3);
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
    await rerunMigration(pool, SQL_FILE);
    expect(await definitionCount(withWorkflows)).toBe(before);
    expect(await published(withWorkflows)).toHaveLength(1);
    expect(await definitionCount(withoutWorkflows)).toBe(0);
  });
});
