// 0405_people_reach_indexes (P7 unit H04): the two partial indexes on the functional manager rows that the team
// reach reads (record-reach.ts managedViaSql and loadReaders). A fresh database migrated to the end is the rehearsal.
// Run with: pnpm --filter @bos/db exec vitest run src/people-reach-indexes-schema.test.ts
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

let testDb: TestDatabase;
let owner: Pool;

beforeAll(async () => {
  testDb = await createTestDatabase();
  owner = new Pool({ connectionString: testDb.ownerUrl, max: 1 });
}, 120_000);

afterAll(async () => {
  await owner?.end();
  await testDb?.drop();
});

describe('0405_people_reach_indexes', () => {
  it('the two team reach indexes exist and are partial on functional rows', async () => {
    const { rows } = await owner.query<{ indexname: string; indexdef: string }>(
      `select indexname, indexdef from pg_indexes
        where schemaname = 'app' and tablename = 'employee_manager_assignments'`,
    );
    const defs = new Map(rows.map((r) => [r.indexname, r.indexdef]));
    const manager = defs.get('employee_manager_assignments_tenant_org_manager_from_idx');
    const report = defs.get('employee_manager_assignments_tenant_org_employee_functional_idx');
    expect(manager).toBeDefined();
    expect(report).toBeDefined();
    expect(manager).toContain("WHERE (kind = 'functional'::text)");
    expect(report).toContain("WHERE (kind = 'functional'::text)");
    expect(manager).toContain('(tenant_id, organization_id, manager_employee_id, effective_from)');
    expect(report).toContain('(tenant_id, organization_id, employee_id, effective_from)');
  });
});
