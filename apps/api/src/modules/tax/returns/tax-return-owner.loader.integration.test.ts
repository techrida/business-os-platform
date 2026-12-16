import { createTenantWithEntity } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { systemActor, withTx, type TxScope } from '../../../platform/db/tx';
import { drizzleTaxReturnHeadLoader } from './tax-return-owner.policy';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

let testDb: TestDatabase;
let owner: Pool;
let appPool: Pool;
let appDb: ReturnType<typeof drizzle>;

beforeAll(async () => {
  testDb = await createTestDatabase();
  owner = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  appPool = new Pool({ connectionString: testDb.appUrl, max: 2 });
  appDb = drizzle({ client: appPool });
});

afterAll(async () => {
  await appPool?.end();
  await owner?.end();
  await testDb?.drop();
});

describe('O3 the loader reads the return under the tenant rule with and without a transaction', () => {
  it('reads the head with and without a transaction, and nothing for another tenant', async () => {
    const tenant = await createTenantWithEntity(appPool);
    const scopeA: TxScope = { tenantId: tenant.tenantId, organizationId: tenant.organizationId };
    const other = await createTenantWithEntity(appPool);
    const scopeB: TxScope = { tenantId: other.tenantId, organizationId: other.organizationId };
    const year = await owner.query<{ id: string }>(
      `INSERT INTO app.fiscal_years (tenant_id, organization_id, label, start_date, end_date)
       VALUES ($1, $2, '2083/84', '2026-07-17', '2027-07-16') RETURNING id`,
      [scopeA.tenantId, scopeA.organizationId],
    );
    const period = await owner.query<{ id: string }>(
      `INSERT INTO app.fiscal_periods
         (tenant_id, organization_id, fiscal_year_id, period_no, bs_year, bs_month, name, start_date, end_date)
       VALUES ($1, $2, $3, 4, 2083, 8, 'Kartik 2083', '2026-10-18', '2026-11-16') RETURNING id`,
      [scopeA.tenantId, scopeA.organizationId, year.rows[0]!.id],
    );
    const row = await owner.query<{ id: string }>(
      `INSERT INTO app.tax_returns (tenant_id, organization_id, kind, fiscal_period_id, status)
       VALUES ($1, $2, 'vat', $3, 'draft') RETURNING id`,
      [scopeA.tenantId, scopeA.organizationId, period.rows[0]!.id],
    );
    const id = row.rows[0]!.id;
    const load = drizzleTaxReturnHeadLoader(appDb as never);
    expect(await load(scopeA, id)).toEqual({
      status: 'draft',
      tenantId: scopeA.tenantId,
      organizationId: scopeA.organizationId,
    });
    expect(await load(scopeB, id)).toBeUndefined();
    const inTx = await withTx(appDb as never, scopeA, systemActor('test'), (tx) =>
      load(scopeA, id, tx),
    );
    expect(inTx).toEqual({
      status: 'draft',
      tenantId: scopeA.tenantId,
      organizationId: scopeA.organizationId,
    });
    void sql;
  });
});
