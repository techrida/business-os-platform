// Migration 0541 publishes the Founder reopen workflow for entities with workflows and preserves custom definitions.
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createTenantWithEntity } from './testing/fixtures.js';
import {
  type MigrationScope as Scope,
  type PublishedWorkflowRow,
  migrateWhere,
  publishedWorkflows,
  rerunMigration,
  seedWorkflow,
} from './testing/migration-harness.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

const MIGRATION = 541;
const KEY = 'gl_period_reopen';
const NAME = 'Period reopen';

let testDb: TestDatabase;
let pool: Pool;
let withWorkflow: Scope;
let withoutWorkflow: Scope;
let customWorkflow: Scope;
let rowsAfterPublish: PublishedWorkflowRow[] = [];

const workflows = (scope: Scope) => publishedWorkflows(pool, scope, [KEY]);

beforeAll(async () => {
  testDb = await createTestDatabase({ migrated: false });
  await migrateWhere(testDb.ownerUrl, (n) => n < MIGRATION, 'bos-0541-');
  pool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  withWorkflow = await createTenantWithEntity(pool);
  await seedWorkflow(pool, withWorkflow, 'test_memo', 'Memo approval');
  withoutWorkflow = await createTenantWithEntity(pool);
  customWorkflow = await createTenantWithEntity(pool);
  await seedWorkflow(pool, customWorkflow, KEY, 'Custom period reopen', {
    documentType: KEY,
    steps: [
      { id: 'finance', kind: 'role', role: 'finance', reason: 'Finance review' },
      { id: 'founder', kind: 'role', role: 'founder', reason: 'Founder approval' },
    ],
    rules: [],
    distinctApprovers: true,
  });
  await migrateWhere(testDb.ownerUrl, (n) => n <= MIGRATION, 'bos-0541-');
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
    await rerunMigration(pool, '0541_gl_period_reopen_workflow.sql');
    expect(await workflows(customWorkflow)).toEqual(before);
    expect(await workflows(withWorkflow)).toEqual(rowsAfterPublish);
  });
});
