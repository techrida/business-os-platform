// The purchase request head loader on a real Postgres with the tenant rule on purchase_requests (unit S01, R-55):
// without a lock it reads in its own READ_ONLY system-actor transaction (never on the bare pool, which carries no
// tenant), and with a lock it reads FOR SHARE in the caller's transaction. Needs Docker.
// Run: pnpm --filter @bos/api exec vitest run src/modules/procurement/requests/purchase-request-owner.loader.integration.test.ts
import 'reflect-metadata';

import {
  createCostCenter,
  createDepartment,
  createStaffUser,
  createTenantWithEntity,
  purchaseRequests,
} from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import type { Db } from '../../../platform/db/db.module';
import { systemActor, withTx, type TxScope } from '../../../platform/db/tx';
import { drizzlePurchaseRequestHeadLoader } from './purchase-request-owner.policy';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let testDb: TestDatabase;
let ownerPool: Pool;
let appPool: Pool;
let appDb: Db;
let scopeA: TxScope;
let scopeB: TxScope;
let prId: string;
let requesterUserId: string;
let departmentId: string;

beforeAll(async () => {
  testDb = await createTestDatabase();
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  appPool = new Pool({ connectionString: testDb.appUrl, max: 2 });
  appDb = drizzle({ client: appPool });

  const a = await createTenantWithEntity(appPool);
  const b = await createTenantWithEntity(appPool);
  scopeA = { tenantId: a.tenantId, organizationId: a.organizationId };
  scopeB = { tenantId: b.tenantId, organizationId: b.organizationId };
  ({ departmentId } = await createDepartment(appPool, scopeA));
  const { costCenterId } = await createCostCenter(appPool, scopeA);
  ({ userId: requesterUserId } = await createStaffUser(appPool, {
    ...scopeA,
    idpOrgId: a.idpOrgId,
  }));
  const [row] = await withTx(appDb, scopeA, systemActor('test'), (tx) =>
    tx
      .insert(purchaseRequests)
      .values({
        ...scopeA,
        requestType: 'goods',
        departmentId,
        requesterUserId,
        costCenterId,
        justification: 'Loader test',
        requiredBy: '2027-01-31',
        budgetCode: 'B-1',
      })
      .returning({ id: purchaseRequests.id }),
  );
  prId = row!.id;

  // The tenant rule on purchase_requests, unless a later unit (X-T06) already turned it on.
  const { rowCount } = await ownerPool.query(
    `SELECT 1 FROM pg_policies
      WHERE schemaname = 'app' AND tablename = 'purchase_requests' AND policyname = 'tenant_isolation'`,
  );
  if (rowCount === 0)
    await ownerPool.query(`SELECT app.enable_tenant_rls('app.purchase_requests')`);
});

afterAll(async () => {
  await appPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
});

describe('drizzlePurchaseRequestHeadLoader', () => {
  it('the loader reads the request under the tenant rule with and without a transaction', async () => {
    const load = drizzlePurchaseRequestHeadLoader(appDb);
    const head = {
      ...scopeA,
      requesterUserId,
      departmentId,
      status: 'draft',
    };

    expect(await load(scopeA, prId)).toEqual(head);
    expect(await load(scopeB, prId)).toBeUndefined();
    expect(
      await withTx(appDb, scopeA, systemActor('test'), (tx) =>
        load(scopeA, prId, { tx, lock: 'share' }),
      ),
    ).toEqual(head);
  });
});
