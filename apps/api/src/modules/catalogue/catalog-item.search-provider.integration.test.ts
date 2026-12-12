// Integration test of the item search provider (P7 S25) on a real Postgres: the one SELECT the global search runs for
// `catalog_item`, inside the caller's read-only transaction (catalog_items has the tenant row rule), through the real
// SearchService. Two tenants hold a matching item; only the caller's tenant is found (AC-7).
// Run: pnpm --filter @bos/api exec vitest run src/modules/catalogue/catalog-item.search-provider.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import { SearchResultSchema, type Permission, type Scope } from '@bos/contracts';
import { createStaffUser, createTenantWithEntity } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import type { Principal } from '../../platform/authz/principal';
import type { Db } from '../../platform/db/db.module';
import { systemActor, withTx, type TxScope } from '../../platform/db/tx';
import type { SearchCaller } from '../search/search.caller';
import { SearchService } from '../search/search.service';
import { catalogItemSearchProvider } from './catalog-item.search-provider';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let testDb: TestDatabase;
let appPool: Pool;
let db: Db;

const scopes: Record<'A' | 'B', TxScope> = {
  A: { tenantId: '', organizationId: '' },
  B: { tenantId: '', organizationId: '' },
};
const idp: Record<'A' | 'B', string> = { A: '', B: '' };
const users: Record<'A' | 'B', string> = { A: '', B: '' };
const items = { a: '', b: '' };

const grants = new Map<Permission, Scope>([['catalogue.read', 'all']]);
const principalOf = (where: 'A' | 'B'): Principal => ({
  userId: users[where],
  zitadelUserId: `z-${users[where]}`,
  ...scopes[where],
  orgKind: 'staff',
  partyId: null,
  idpOrgId: idp[where],
  roles: ['procurement'],
  departmentId: null,
  level: 'staff',
  status: 'active',
  grants,
});
const caller = {
  current: () => ({
    scope: scopes.A,
    actor: { kind: 'user' as const, id: users.A, correlationId: 'test-catalog-item-search' },
    principal: principalOf('A'),
  }),
} as unknown as SearchCaller;

/** One item of `scope`, on a unit of its own tenant, so `lap` finds it by code and by name. */
async function seedItem(scope: TxScope, code: string, name: string): Promise<string> {
  return withTx(db, scope, systemActor('test'), async (tx) => {
    const unit = await tx.execute<{ id: string }>(
      sql`INSERT INTO app.sales_units (tenant_id, code) VALUES (${scope.tenantId}, ${`u-${randomUUID().slice(0, 8)}`}) RETURNING id`,
    );
    const item = await tx.execute<{ id: string }>(
      sql`INSERT INTO app.catalog_items (tenant_id, code, name, item_type, tracking, unit_id)
          VALUES (${scope.tenantId}, ${code}, ${name}, 'non_stock', 'none', ${unit.rows[0]!.id})
          RETURNING id`,
    );
    return item.rows[0]!.id;
  });
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appUrl, max: 4 });
  db = drizzle({ client: appPool });

  for (const where of ['A', 'B'] as const) {
    const tenant = await createTenantWithEntity(appPool);
    scopes[where] = { tenantId: tenant.tenantId, organizationId: tenant.organizationId };
    idp[where] = tenant.idpOrgId;
    users[where] = (
      await createStaffUser(appPool, { ...scopes[where], idpOrgId: tenant.idpOrgId })
    ).userId;
  }
  items.a = await seedItem(scopes.A, 'LAP-01', 'Laptop 14');
  items.b = await seedItem(scopes.B, 'LAP-02', 'Laptop 16');
});

afterAll(async () => {
  await appPool?.end();
  await testDb?.drop();
});

describe('the catalog_item search provider', () => {
  it("finds items of the caller's tenant by code and name", async () => {
    const service = new SearchService(db, caller);
    service.registerProvider(catalogItemSearchProvider);
    const found = await service.search({ q: 'lap', limit: 5 });
    expect(() => SearchResultSchema.parse(found)).not.toThrow();
    expect(found.groups).toEqual([
      {
        type: 'catalog_item',
        label: 'Items',
        listHref: '/inventory/items?q=lap',
        hits: [
          {
            type: 'catalog_item',
            id: items.a,
            title: 'Laptop 14',
            subtitle: 'LAP-01',
            status: 'active',
            href: `/inventory/items/${items.a}`,
          },
        ],
      },
    ]);
  });

  it("reads the item of the caller's tenant only, inside the caller's transaction", async () => {
    const rows = await withTx(db, scopes.A, systemActor('test'), (tx) =>
      tx.execute<{ type: string; id: string; title: string; subtitle: string }>(
        catalogItemSearchProvider.fragment('lap', principalOf('A')),
      ),
    );
    expect(rows.rows).toHaveLength(1);
    expect(rows.rows[0]).toMatchObject({
      type: 'catalog_item',
      id: items.a,
      title: 'Laptop 14',
      subtitle: 'LAP-01',
    });
    // Tenant B's item never reaches tenant A, even though it matches the same query.
    expect(rows.rows.some((r) => r.id === items.b)).toBe(false);
  });

  it('names its permission, its list and the link of one item', () => {
    expect(catalogItemSearchProvider).toMatchObject({
      type: 'catalog_item',
      label: 'Items',
      permission: 'catalogue.read',
      listPath: '/inventory/items',
    });
    expect(catalogItemSearchProvider.link(items.a)).toBe(`/inventory/items/${items.a}`);
  });
});
