// Document number readers for stock screens (P7 unit S22): empty answers for no ids, unknown ids and source types
// without a reader. A real receipt number is checked by S26's tests once receipts post stock.
// Needs Docker. Run: pnpm --filter @bos/api exec vitest run src/modules/inventory/stock/source-numbers.integration.test.ts
import { randomUUID } from 'node:crypto';

import { createTenantWithEntity } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import type { Db } from '../../../platform/db/db.module';
import { READ_ONLY, systemActor, type TxScope, withTx } from '../../../platform/db/tx';
import { receiptNumbers, sourceNumbers, vendorBillNumbers } from './source-numbers';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let testDb: TestDatabase;
let appPool: Pool;
let db: Db;
let scope: TxScope;

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appUrl, max: 2 });
  db = drizzle({ client: appPool });
  const tenant = await createTenantWithEntity(appPool);
  scope = { tenantId: tenant.tenantId, organizationId: tenant.organizationId };
});

afterAll(async () => {
  await appPool?.end();
  await testDb?.drop();
});

describe('stock document numbers', () => {
  it('answers empty maps for no ids, unknown ids and types without a reader', async () => {
    const answers = await withTx(
      db,
      scope,
      systemActor('test'),
      async (tx) => [
        await receiptNumbers(tx, scope, []),
        await vendorBillNumbers(tx, scope, []),
        await receiptNumbers(tx, scope, [randomUUID()]),
        await sourceNumbers(tx, scope, [
          { sourceType: 'stock_issue', sourceId: randomUUID() },
          { sourceType: 'receipt', sourceId: randomUUID() },
        ]),
      ],
      READ_ONLY,
    );
    expect(answers).toEqual([new Map(), new Map(), new Map(), new Map()]);
  });
});
