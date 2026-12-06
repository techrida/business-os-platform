// searchPage's fuzzy step under row-level security (X-T06, 0312). The fuzzy step opens its own transaction through
// connect(), which X-T03's tenant pool does not wrap, so it must set the tenant itself or app.departments' policy
// hides every row. Queried as bos_app through tenantScopedPool, as the API does.
// Run: pnpm --filter @bos/api exec vitest run src/platform/list/search-page.tenant.integration.test.ts
import { createDepartment, createTenantWithEntity, departments } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { asc, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { tenantScopedPool, type Db } from '../db/db.module';
import { runWithTenantScope } from '../db/tenant-scope';
import { searchPage } from './search-page';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let testDb: TestDatabase;
let owner: Pool;
let appPool: Pool;
let db: Db;
let a: { tenantId: string; organizationId: string };
let aDepartmentId: string;

beforeAll(async () => {
  testDb = await createTestDatabase();
  owner = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  appPool = new Pool({ connectionString: testDb.appUrl, max: 2 });
  db = drizzle({ client: tenantScopedPool(appPool) });
  a = await createTenantWithEntity(owner);
  const b = await createTenantWithEntity(owner);
  ({ departmentId: aDepartmentId } = await createDepartment(owner, {
    ...a,
    name: 'Himalayan Traders',
  }));
  await createDepartment(owner, { ...b, name: 'Himalayan Traders' });
});

afterAll(async () => {
  await Promise.all([owner?.end(), appPool?.end()]);
  await testDb?.drop();
});

describe('searchPage under row-level security', () => {
  it("SP1 fuzzy search finds the tenant's rows under row-level security", async () => {
    const result = await runWithTenantScope(
      a.tenantId,
      async () =>
        await searchPage(db, {
          q: 'Himalyan',
          columns: [departments.name],
          where: eq(departments.tenantId, a.tenantId),
          orderBy: [asc(departments.id)],
          limit: 10,
          offset: 0,
          rows: (tx, p) =>
            tx
              .select()
              .from(departments)
              .where(p.where)
              .orderBy(...p.orderBy)
              .limit(p.limit)
              .offset(p.offset),
          count: (tx, where) => tx.$count(departments, where),
        }),
    );
    expect(result.fuzzy).toBe(true);
    expect(result.rows.map((r) => r.id)).toEqual([aDepartmentId]);
  });
});
