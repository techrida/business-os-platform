import 'reflect-metadata';

// Item categories on Finance's links tab (P7 unit S22): the rows of one tenant, labelled and flagged, and the
// registration in the link owner registry. Needs Docker (Testcontainers).
// Run: pnpm --filter @bos/api exec vitest run src/modules/inventory/stock/catalog-category.link-owner.integration.test.ts
import { createTenantWithEntity } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { type Db } from '../../../platform/db/db.module';
import { READ_ONLY, systemActor, type TxScope, withTx } from '../../../platform/db/tx';
import { GlLinkOwnerRegistry } from '../../ledger/gl-link-owner.registry';
import { catalogCategoryLinkOwner } from './catalog-category.link-owner';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let testDb: TestDatabase;
let appPool: Pool;
let db: Db;
let scopeA: TxScope;
let scopeB: TxScope;

function category(scope: TxScope, code: string, name: string, status: string) {
  return withTx(db, scope, systemActor('test'), async (tx) =>
    tx.execute(
      sql`INSERT INTO app.catalog_categories (tenant_id, code, name, status, retired_at)
          VALUES (${scope.tenantId}, ${code}, ${name}, ${status}, ${status === 'retired' ? sql`now()` : null})`,
    ),
  );
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appUrl, max: 2 });
  db = drizzle({ client: appPool });
  const a = await createTenantWithEntity(appPool);
  const b = await createTenantWithEntity(appPool);
  scopeA = { tenantId: a.tenantId, organizationId: a.organizationId };
  scopeB = { tenantId: b.tenantId, organizationId: b.organizationId };
  await category(scopeA, 'OLD', 'Old', 'retired');
  await category(scopeA, 'EL', 'Electronics', 'active');
  await category(scopeB, 'XB', 'Other tenant', 'active');
}, 180_000);

afterAll(async () => {
  await appPool?.end();
  await testDb?.drop();
});

describe('catalogCategoryLinkOwner', () => {
  it("lists item categories for Finance's links tab", async () => {
    const rows = await withTx(
      db,
      scopeA,
      systemActor('test'),
      (tx) => catalogCategoryLinkOwner.listRows(tx, scopeA),
      READ_ONLY,
    );
    expect(rows.map((r) => [r.label, r.active])).toEqual([
      ['EL Electronics', true],
      ['OLD Old', false],
    ]);
    const registry = new GlLinkOwnerRegistry();
    registry.register(catalogCategoryLinkOwner);
    expect(registry.sources()).toContain(catalogCategoryLinkOwner);
  });
});
