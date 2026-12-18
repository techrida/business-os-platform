// Migration 0636 (P7 unit F19) on real Postgres, against entities with workflows, without workflows, and with their
// own bank_reconciliation workflow. It migrates each test database through 0636 only.
// Run with: pnpm --filter @bos/db exec vitest run src/bank-reconciliation-workflow-migration.test.ts
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createTenantWithEntity, type TenantWithEntity } from './testing/fixtures.js';
import {
  migrateWhere,
  publishedWorkflows,
  rerunMigration,
  seedWorkflow,
  workflowDefinitionCount,
} from './testing/migration-harness.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

const TAG = '0636_bank_reconciliation_workflow';

let testDb: TestDatabase;
let pool: Pool;
let withWorkflows: TenantWithEntity;
let withoutWorkflows: TenantWithEntity;
let alreadyPublished: TenantWithEntity;

beforeAll(async () => {
  testDb = await createTestDatabase({ migrated: false });
  const migrationNumber = Number(TAG.slice(0, 4));
  await migrateWhere(testDb.ownerUrl, (number) => number < migrationNumber, 'bos-f19-workflow-');
  pool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });

  withWorkflows = await createTenantWithEntity(pool);
  await seedWorkflow(pool, withWorkflows, 'test_memo', 'Memo approval');
  withoutWorkflows = await createTenantWithEntity(pool);
  alreadyPublished = await createTenantWithEntity(pool);
  await seedWorkflow(
    pool,
    alreadyPublished,
    'bank_reconciliation',
    'Our own bank reconciliation approval',
  );

  await migrateWhere(testDb.ownerUrl, (number) => number <= migrationNumber, 'bos-f19-workflow-');
}, 180_000);

afterAll(async () => {
  await pool?.end();
  await testDb?.drop();
});

describe('0636 bank reconciliation workflow migration', () => {
  it('M1 publishes bank_reconciliation for an entity with workflows', async () => {
    const rows = await publishedWorkflows(pool, withWorkflows, ['bank_reconciliation']);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      name: 'Bank reconciliation approval',
      document_type: 'bank_reconciliation',
      version: 1,
      status: 'published',
      current: true,
    });
    const spec = rows[0]?.spec as { documentType: string; steps: { role: string }[] };
    expect(spec.documentType).toBe('bank_reconciliation');
    expect(spec.steps.map((step) => step.role)).toEqual(['finance']);
  });

  it('M2 leaves an entity without workflows or with the workflow alone', async () => {
    expect(await workflowDefinitionCount(pool, withoutWorkflows)).toBe(0);
    expect(
      (await publishedWorkflows(pool, alreadyPublished, ['bank_reconciliation'])).map(
        (row) => row.name,
      ),
    ).toEqual(['Our own bank reconciliation approval']);
    expect(await workflowDefinitionCount(pool, alreadyPublished)).toBe(1);

    const before = await workflowDefinitionCount(pool, withWorkflows);
    await rerunMigration(pool, `${TAG}.sql`);
    expect(await workflowDefinitionCount(pool, withWorkflows)).toBe(before);
    expect(await publishedWorkflows(pool, withWorkflows, ['bank_reconciliation'])).toHaveLength(1);
    expect(await workflowDefinitionCount(pool, withoutWorkflows)).toBe(0);
  });
});
