import {
  DEFAULT_ROLE_PERMISSIONS,
  type Permission,
  type RoleKey,
  type Scope,
} from '@bos/contracts';
import { createDb } from '@bos/db';
import { createTestDatabase } from '@bos/db/testing';
import { sql } from 'drizzle-orm';

import type { Db, DbTransaction } from '../../../../platform/db/db.module';
import type { TxScope } from '../../../../platform/db/tx';
import type { SharedStockAdjustmentsDb } from '../../adjustments/test/stock-adjustments.fixture';

export function createSharedReturnsDb(): {
  get: () => Promise<SharedStockAdjustmentsDb>;
  close: () => Promise<void>;
} {
  let shared: SharedStockAdjustmentsDb | null = null;
  return {
    async get(): Promise<SharedStockAdjustmentsDb> {
      if (shared) return shared;
      const testDb = await createTestDatabase();
      // appNoRlsUrl: the service tests call services outside a request context, when RLS has no tenant set.
      const appHandle = createDb(testDb.appNoRlsUrl, { max: 8 });
      const ownerHandle = createDb(testDb.ownerUrl, { max: 2 });
      shared = {
        testDb,
        appPool: appHandle.pool,
        ownerPool: ownerHandle.pool,
        db: appHandle.db as unknown as Db,
      };
      return shared;
    },
    async close(): Promise<void> {
      if (!shared) return;
      const current = shared;
      shared = null;
      await current.appPool.end();
      await current.ownerPool.end();
      await current.testDb.drop();
    },
  };
}

export function roleGrantsWith(
  role: RoleKey,
  extra: readonly [Permission, Scope][],
): Map<Permission, Scope> {
  return new Map<Permission, Scope>([
    ...(Object.entries(DEFAULT_ROLE_PERMISSIONS[role] ?? {}) as [Permission, Scope][]),
    ...extra,
  ]);
}

export async function insertReturnsLocation(
  run: <T>(work: (tx: DbTransaction) => Promise<T>, scope?: TxScope) => Promise<T>,
  scope: TxScope,
  warehouseId: string,
  code: string,
  kind: 'storage' | 'quarantine',
): Promise<string> {
  return run(async (tx) => {
    const result = await tx.execute<{ id: string }>(sql`
      INSERT INTO app.warehouse_locations (tenant_id, organization_id, warehouse_id, code, name, kind)
      VALUES (${scope.tenantId}, ${scope.organizationId}, ${warehouseId}, ${code}, ${code}, ${kind})
      RETURNING id
    `);
    return result.rows[0]!.id;
  }, scope);
}
