// Integration test of CATALOGUE_READ_PORT on a real Postgres (P7 S20): the fields Commercial's C13 asks for, served
// through searchPage, under the tenant row rule. The service runs on the bos_app pool, so row-level security
// applies; the rows are written through the owner pool.
// Run: pnpm --filter @bos/api exec vitest run src/modules/catalogue/catalogue-read.port.integration.test.ts
import 'reflect-metadata';

import { CatalogItemReadSchema } from '@bos/contracts';
import { createStaffUser, createTenantWithEntity } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../platform/audit/audit.service';
import type { Db } from '../../platform/db/db.module';
import { READ_ONLY, systemActor, withTx, type TxScope } from '../../platform/db/tx';
import { EventsService } from '../../platform/events/events.service';
import { NoopStockAvailabilityAdapter } from '../inventory/ports/noop-stock-availability.adapter';
import type { CatalogueCaller } from './catalogue.caller';
import { CatalogueItemsService } from './catalogue-items.service';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let testDb: TestDatabase;
let appPool: Pool;
let ownerPool: Pool;
let appDb: Db;
let ownerDb: Db;
let scopeA: TxScope;
let scopeB: TxScope;
let port: CatalogueItemsService;
const ids: Record<'cab' | 'srv' | 'him', string> = { cab: '', srv: '', him: '' };

/** Writes one item and its prices through the owner pool; answers its id. */
async function seedItem(
  scope: TxScope,
  userId: string,
  refs: { unitId: string; categoryId: string },
  item: { code: string; name: string; itemType: 'stock' | 'service'; standardCost?: string },
  prices: readonly { currency: string; unitPrice: string }[],
): Promise<string> {
  return withTx(ownerDb, scope, systemActor('test'), async (tx) => {
    const inserted = await tx.execute<{ id: string }>(
      sql`INSERT INTO app.catalog_items (tenant_id, code, name, item_type, unit_id, category_id, standard_cost)
          VALUES (${scope.tenantId}, ${item.code}, ${item.name}, ${item.itemType}, ${refs.unitId},
                  ${item.itemType === 'stock' ? refs.categoryId : null}, ${item.standardCost ?? null})
          RETURNING id`,
    );
    const id = inserted.rows[0]!.id;
    for (const price of prices) {
      await tx.execute(
        sql`INSERT INTO app.catalog_item_prices (tenant_id, item_id, currency, unit_price, effective_from, created_by)
            VALUES (${scope.tenantId}, ${id}, ${price.currency}, ${price.unitPrice}, DATE '2026-01-01', ${userId})`,
      );
    }
    return id;
  });
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appUrl, max: 4 });
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  appDb = drizzle({ client: appPool });
  ownerDb = drizzle({ client: ownerPool });

  const tenantA = await createTenantWithEntity(appPool);
  const tenantB = await createTenantWithEntity(appPool);
  scopeA = { tenantId: tenantA.tenantId, organizationId: tenantA.organizationId };
  scopeB = { tenantId: tenantB.tenantId, organizationId: tenantB.organizationId };
  const { userId } = await createStaffUser(appPool, { ...scopeA, idpOrgId: tenantA.idpOrgId });
  const refs = await withTx(ownerDb, scopeA, systemActor('test'), async (tx) => {
    const unit = await tx.execute<{ id: string }>(
      sql`INSERT INTO app.sales_units (tenant_id, code) VALUES (${scopeA.tenantId}, 'pcs') RETURNING id`,
    );
    const category = await tx.execute<{ id: string }>(
      sql`INSERT INTO app.catalog_categories (tenant_id, code, name)
          VALUES (${scopeA.tenantId}, 'NET', 'Networking') RETURNING id`,
    );
    return { unitId: unit.rows[0]!.id, categoryId: category.rows[0]!.id };
  });
  const twoPrices = [
    { currency: 'NPR', unitPrice: '1300.00' },
    { currency: 'USD', unitPrice: '10.00' },
  ];
  ids.cab = await seedItem(
    scopeA,
    userId,
    refs,
    { code: 'CAB-01', name: 'Network cable', itemType: 'stock' },
    twoPrices,
  );
  ids.srv = await seedItem(
    scopeA,
    userId,
    refs,
    { code: 'SRV-01', name: 'Installation service', itemType: 'service', standardCost: '500.00' },
    twoPrices,
  );
  ids.him = await seedItem(
    scopeA,
    userId,
    refs,
    { code: 'HIM-01', name: 'Himalyan Traders Pvt Ltd', itemType: 'service' },
    [],
  );

  // The port reads with its scope argument, never the request caller.
  const noCaller = {
    current: () => {
      throw new Error('the read port must not read the request caller');
    },
  } as unknown as CatalogueCaller;
  port = new CatalogueItemsService(
    appDb,
    noCaller,
    new AuditService(appDb),
    new EventsService(),
    new NoopStockAvailabilityAdapter(),
  );
});

afterAll(async () => {
  await appPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
});

describe('CATALOGUE_READ_PORT', () => {
  it('the read port answers the fields Commercial asks for through searchPage', async () => {
    const cable = await port.getItem(scopeA, ids.cab, 'USD');
    const service = await port.getItem(scopeA, ids.srv, 'USD');
    expect(CatalogItemReadSchema.parse(cable)).toEqual(cable);
    expect(CatalogItemReadSchema.parse(service)).toEqual(service);
    expect(cable).toMatchObject({
      code: 'CAB-01',
      kind: 'goods',
      itemType: 'stock',
      unitCode: 'pcs',
      salePrice: { currency: 'USD', unitPrice: '10.00' },
      unitCostNpr: null,
      status: 'active',
    });
    expect(service).toMatchObject({
      code: 'SRV-01',
      kind: 'service',
      salePrice: { currency: 'USD', unitPrice: '10.00' },
      unitCostNpr: '500.00',
    });
    expect((await port.getItem(scopeA, ids.cab))?.salePrice).toEqual({
      currency: 'NPR',
      unitPrice: '1300.00',
    });

    expect(await port.getItem(scopeA, '00000000-0000-4000-8000-000000000000')).toBeNull();
    expect(await port.getItems(scopeA, [])).toEqual([]);
    expect((await port.getItems(scopeA, [ids.cab, ids.srv])).map((r) => r.code).sort()).toEqual([
      'CAB-01',
      'SRV-01',
    ]);

    const found = await port.searchItems(scopeA, { q: 'serv', limit: 10, offset: 0 });
    expect(found.total).toBe(1);
    expect(found.rows.map((r) => r.code)).toEqual(['SRV-01']);

    expect(await port.getItem(scopeB, ids.srv)).toBeNull();
    expect(await port.getItems(scopeB, [ids.cab, ids.srv])).toEqual([]);
    expect((await port.searchItems(scopeB, { limit: 10, offset: 0 })).total).toBe(0);
  });

  it("readInTx reads with the caller's transaction and the tenant filter", async () => {
    const inA = <T>(fn: (reader: ReturnType<CatalogueItemsService['readInTx']>) => Promise<T>) =>
      withTx(appDb, scopeA, systemActor('test'), (tx) => fn(port.readInTx(tx, scopeA)), READ_ONLY);

    expect(await inA((reader) => reader.getItem(ids.srv, 'USD'))).toMatchObject({
      code: 'SRV-01',
      salePrice: { currency: 'USD', unitPrice: '10.00' },
    });
    // No exact hit for 'Himalayan', so only searchPage's fuzzy branch finds the typo'd name.
    const fuzzy = await inA((reader) =>
      reader.searchItems({ q: 'Himalayan', limit: 10, offset: 0 }),
    );
    expect(fuzzy.total).toBe(1);
    expect(fuzzy.rows.map((r) => r.code)).toEqual(['HIM-01']);

    expect(
      await withTx(
        appDb,
        scopeB,
        systemActor('test'),
        (tx) => port.readInTx(tx, scopeB).getItem(ids.srv),
        READ_ONLY,
      ),
    ).toBeNull();
  });
});
