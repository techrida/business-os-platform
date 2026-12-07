// Integration test of items and prices on a real Postgres (P7 S20): create with replay and one domain event, the
// item shape rules, retire and restore, the price in force today, cost hidden without the grant, stale versions,
// another tenant's rows, and the list with search, filters and paging. Real: migrations, bos_app queries (row-level
// security), the service, AuditService and EventsService. Faked: the caller (no HTTP request) and the stock port.
// Run: pnpm --filter @bos/api exec vitest run src/modules/catalogue/catalogue-items.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import { CatalogItemViewSchema, type CreateCatalogItemBody } from '@bos/contracts';
import { createStaffUser, createTenantWithEntity } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../platform/audit/audit.service';
import type { Principal } from '../../platform/authz/principal';
import type { Db } from '../../platform/db/db.module';
import { systemActor, withTx, type TxScope } from '../../platform/db/tx';
import { EventsService } from '../../platform/events/events.service';
import { NoopStockAvailabilityAdapter } from '../inventory/ports/noop-stock-availability.adapter';
import { kathmanduDay } from '../quotations/reference/reference.types';
import type { CatalogueCaller } from './catalogue.caller';
import { CatalogueCategoriesService } from './catalogue-categories.service';
import { CatalogueItemsService } from './catalogue-items.service';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

interface TenantRefs {
  scope: TxScope;
  userId: string;
  unitId: string;
  categoryId: string;
}

let testDb: TestDatabase;
let appPool: Pool;
let ownerPool: Pool;
let db: Db;
let a: TenantRefs;
let b: TenantRefs;

const WRITER: Principal['grants'] = new Map([
  ['catalogue.read', 'all'],
  ['catalogue.write', 'all'],
  ['catalogue.price.write', 'all'],
  ['inventory.cost.read', 'all'],
]);
const current: { refs: TenantRefs | null; grants: Principal['grants'] } = {
  refs: null,
  grants: WRITER,
};
const caller = {
  current: () => {
    const refs = current.refs!;
    return {
      scope: refs.scope,
      actor: { kind: 'user' as const, id: refs.userId, correlationId: `test-${randomUUID()}` },
      principal: {
        userId: refs.userId,
        zitadelUserId: 'z-user-1',
        ...refs.scope,
        orgKind: 'staff',
        partyId: null,
        idpOrgId: 'unused',
        roles: [],
        departmentId: null,
        status: 'active',
        grants: current.grants,
      } satisfies Principal,
    };
  },
} as unknown as CatalogueCaller;

let items: CatalogueItemsService;

async function newTenant(): Promise<TenantRefs> {
  const tenant = await createTenantWithEntity(appPool);
  const scope = { tenantId: tenant.tenantId, organizationId: tenant.organizationId };
  const { userId } = await createStaffUser(appPool, { ...scope, idpOrgId: tenant.idpOrgId });
  return withTx(db, scope, systemActor('test'), async (tx) => {
    const unit = await tx.execute<{ id: string }>(
      sql`INSERT INTO app.sales_units (tenant_id, code) VALUES (${scope.tenantId}, 'pcs') RETURNING id`,
    );
    const category = await tx.execute<{ id: string }>(
      sql`INSERT INTO app.catalog_categories (tenant_id, code, name)
          VALUES (${scope.tenantId}, 'HW', 'Hardware') RETURNING id`,
    );
    return { scope, userId, unitId: unit.rows[0]!.id, categoryId: category.rows[0]!.id };
  });
}

const stockBody = (refs: TenantRefs, code: string): CreateCatalogItemBody => ({
  code,
  name: `Item ${code}`,
  itemType: 'stock',
  tracking: 'serial',
  unitId: refs.unitId,
  categoryId: refs.categoryId,
  isSold: true,
  isPurchased: true,
});

const serviceBody = (refs: TenantRefs, code: string): CreateCatalogItemBody => ({
  code,
  name: `Service ${code}`,
  itemType: 'service',
  tracking: 'none',
  unitId: refs.unitId,
  isSold: true,
  isPurchased: false,
});

/** The status, code and message of a refused call. */
async function refusal(
  run: () => Promise<unknown>,
): Promise<{ status: number | undefined; code: string | undefined; message: string | undefined }> {
  try {
    await run();
  } catch (error) {
    const e = error as {
      getStatus?: () => number;
      getResponse?: () => string | { code?: string; message?: string };
    };
    const body = e.getResponse?.();
    return typeof body === 'object'
      ? { status: e.getStatus?.(), code: body.code, message: body.message }
      : { status: e.getStatus?.(), code: undefined, message: body };
  }
  throw new Error('expected a refusal');
}

const dayOffset = (days: number) => kathmanduDay(new Date(Date.now() + days * 86_400_000));

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appUrl, max: 4 });
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 1 });
  db = drizzle({ client: appPool });
  a = await newTenant();
  b = await newTenant();
  items = new CatalogueItemsService(
    db,
    caller,
    new AuditService(db),
    new EventsService(),
    new NoopStockAvailabilityAdapter(),
  );
});

beforeEach(() => {
  current.refs = a;
  current.grants = WRITER;
});

afterAll(async () => {
  await appPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
});

async function auditActions(entityId: string): Promise<string[]> {
  const { rows } = await ownerPool.query<{ action: string }>(
    `SELECT action FROM audit.audit_events WHERE entity_id = $1 AND action LIKE 'catalogue.%' ORDER BY occurred_at, id`,
    [entityId],
  );
  return rows.map((r) => r.action);
}

describe('items', () => {
  it('creates an item, replays the same key, publishes one event and refuses a used code in any case', async () => {
    const key = randomUUID();
    const created = await items.create(stockBody(a, 'LAP-01'), key);
    expect(CatalogItemViewSchema.parse(created)).toEqual(created);
    expect(created).toMatchObject({
      code: 'LAP-01',
      itemType: 'stock',
      tracking: 'serial',
      unitCode: 'pcs',
      categoryName: 'Hardware',
      status: 'active',
      version: 1,
      salePrice: null,
      availableQuantity: '0.0000',
      can: { edit: true, price: true, retire: true, restore: false },
    });
    const replay = await items.create(stockBody(a, 'LAP-01'), key);
    expect(replay.id).toBe(created.id);

    const { rows } = await ownerPool.query<{ payload: { change: string; code: string } }>(
      `SELECT payload FROM app.domain_events WHERE type = 'catalogue.item.changed' AND entity_id = $1`,
      [created.id],
    );
    expect(rows.map((r) => r.payload)).toEqual([
      { itemId: created.id, code: 'LAP-01', change: 'created' },
    ]);
    expect(await auditActions(created.id)).toEqual(['catalogue.item.created']);

    expect(await refusal(() => items.create(stockBody(a, 'lap-01'), randomUUID()))).toEqual({
      status: 409,
      code: 'conflict',
      message: 'An item with this code already exists',
    });
  });

  it('refuses tracking on a non-stock item and a stock item without category', async () => {
    expect(
      await refusal(() =>
        items.create(
          { ...serviceBody(a, 'NS-01'), itemType: 'non_stock', tracking: 'serial' },
          randomUUID(),
        ),
      ),
    ).toEqual({
      status: 422,
      code: 'validation_failed',
      message: 'Only stock items can track serial numbers or batches.',
    });
    const { categoryId: _dropped, ...noCategory } = stockBody(a, 'ST-01');
    expect(await refusal(() => items.create(noCategory, randomUUID()))).toEqual({
      status: 422,
      code: 'validation_failed',
      message: 'Choose a category for a stock item.',
    });
  });

  it('retires and restores, and a retired item is still readable', async () => {
    const item = await items.create(stockBody(a, 'RET-01'), randomUUID());
    const retired = await items.retire(item.id, { expectedVersion: item.version }, randomUUID());
    expect(retired).toMatchObject({
      status: 'retired',
      can: { edit: false, price: false, retire: false, restore: true },
    });
    expect(retired.retiredAt).not.toBeNull();
    expect(await items.get(item.id)).toMatchObject({ id: item.id, status: 'retired' });

    expect(
      await refusal(() =>
        items.retire(item.id, { expectedVersion: retired.version }, randomUUID()),
      ),
    ).toEqual({ status: 409, code: 'invalid_transition', message: 'This item is already retired' });
    expect(
      await refusal(() =>
        items.addPrice(
          item.id,
          { currency: 'NPR', unitPrice: '10.00', effectiveFrom: dayOffset(0) },
          randomUUID(),
        ),
      ),
    ).toEqual({ status: 409, code: 'invalid_transition', message: 'This item is retired' });
    expect(
      await refusal(() =>
        items.update(item.id, { name: 'X', expectedVersion: retired.version }, randomUUID()),
      ),
    ).toEqual({ status: 409, code: 'invalid_transition', message: 'This item is retired' });

    const restored = await items.restore(
      item.id,
      { expectedVersion: retired.version },
      randomUUID(),
    );
    expect(restored).toMatchObject({ status: 'active', retiredAt: null });
    expect(await auditActions(item.id)).toEqual([
      'catalogue.item.created',
      'catalogue.item.retired',
      'catalogue.item.restored',
    ]);
  });

  it('the sale price is the newest price in force today', async () => {
    const item = await items.create(stockBody(a, 'PRC-01'), randomUUID());
    await items.addPrice(
      item.id,
      { currency: 'NPR', unitPrice: '100.00', effectiveFrom: dayOffset(-1) },
      randomUUID(),
    );
    await items.addPrice(
      item.id,
      { currency: 'NPR', unitPrice: '150.00', effectiveFrom: dayOffset(1) },
      randomUUID(),
    );
    const view = await items.addPrice(
      item.id,
      { currency: 'USD', unitPrice: '1.00', effectiveFrom: dayOffset(-1) },
      randomUUID(),
    );
    expect(view.salePrice).toEqual({ currency: 'NPR', unitPrice: '100.00' });
    expect((await items.get(item.id)).prices).toHaveLength(3);
    expect(await auditActions(item.id)).toEqual([
      'catalogue.item.created',
      'catalogue.item.price_added',
      'catalogue.item.price_added',
      'catalogue.item.price_added',
    ]);

    expect(
      await refusal(() =>
        items.addPrice(
          item.id,
          { currency: 'NPR', unitPrice: '99.00', effectiveFrom: dayOffset(-1) },
          randomUUID(),
        ),
      ),
    ).toEqual({
      status: 409,
      code: 'conflict',
      message: 'A price in this currency already starts on that date',
    });
  });

  it('hides standard cost without inventory.cost.read', async () => {
    const created = await items.create(
      { ...serviceBody(a, 'SRV-COST'), standardCost: '500.00' },
      randomUUID(),
    );
    expect(created).toMatchObject({ standardCost: '500.00', unitCostNpr: '500.00' });

    current.grants = new Map([['catalogue.read', 'all']]);
    const hidden = await items.get(created.id);
    expect(hidden).not.toHaveProperty('standardCost');
    expect(hidden).not.toHaveProperty('unitCostNpr');
    expect(hidden.can).toEqual({ edit: false, price: false, retire: false, restore: false });
  });

  it('refuses to set or clear a standard cost without inventory.cost.read', async () => {
    current.grants = new Map([
      ['catalogue.read', 'all'],
      ['catalogue.write', 'all'],
    ]);
    expect(
      (
        await refusal(() =>
          items.create({ ...serviceBody(a, 'SRV-NOCOST'), standardCost: '1.00' }, randomUUID()),
        )
      ).status,
    ).toBe(403);
    const plain = await items.create(serviceBody(a, 'SRV-PLAIN'), randomUUID());
    expect(
      (
        await refusal(() =>
          items.update(
            plain.id,
            { standardCost: null, expectedVersion: plain.version },
            randomUUID(),
          ),
        )
      ).status,
    ).toBe(403);
    expect(
      await items.update(
        plain.id,
        { name: 'Renamed', expectedVersion: plain.version },
        randomUUID(),
      ),
    ).toMatchObject({ name: 'Renamed' });
  });

  it("answers 409 for a stale version and 404 for another tenant's item", async () => {
    const item = await items.create(stockBody(a, 'VER-01'), randomUUID());
    expect(
      (await refusal(() => items.update(item.id, { name: 'X', expectedVersion: 99 }, randomUUID())))
        .status,
    ).toBe(409);

    current.refs = b;
    const other = await items.create(stockBody(b, 'B-01'), randomUUID());
    current.refs = a;
    expect(await refusal(() => items.get(other.id))).toMatchObject({
      status: 404,
      code: 'not_found',
      message: 'Item not found',
    });
    expect(
      await refusal(() =>
        items.update(item.id, { unitId: b.unitId, expectedVersion: item.version }, randomUUID()),
      ),
    ).toEqual({ status: 404, code: 'not_found', message: 'Unit not found' });
  });

  it('lists with search, filters, paging and the total', async () => {
    const refs = await newTenant();
    current.refs = refs;
    for (let n = 1; n <= 30; n += 1) {
      const code = `IT-${String(n).padStart(2, '0')}`;
      await items.create(
        n % 2 === 0 ? serviceBody(refs, code) : stockBody(refs, code),
        randomUUID(),
      );
    }
    const page = await items.list({ q: 'IT-1', limit: 5, offset: 0 });
    // IT-10 to IT-19 contain "IT-1" (the spec's 11 counted one too many; IT-01 does not contain it).
    expect(page.total).toBe(10);
    expect(page.rows.map((r) => r.code)).toEqual(['IT-10', 'IT-11', 'IT-12', 'IT-13', 'IT-14']);
    expect((await items.list({ itemType: ['service'], limit: 25, offset: 0 })).total).toBe(15);
    expect((await items.list({ status: ['retired'], limit: 25, offset: 0 })).total).toBe(0);
  });
});

describe('items in categories', () => {
  it('refuses a new item in a retired category', async () => {
    const categories = new CatalogueCategoriesService(db, caller, new AuditService(db));
    const old = await categories.create({ code: 'OLD', name: 'Old things' }, randomUUID());
    await categories.update(
      old.id,
      { status: 'retired', expectedVersion: old.version },
      randomUUID(),
    );
    expect(
      await refusal(() =>
        items.create({ ...stockBody(a, 'OLD-01'), categoryId: old.id }, randomUUID()),
      ),
    ).toEqual({ status: 409, code: 'invalid_transition', message: 'That category is retired' });
  });

  it('edits an item that sits in a retired category without moving it', async () => {
    const categories = new CatalogueCategoriesService(db, caller, new AuditService(db));
    const shelf = await categories.create({ code: 'SHELF', name: 'Shelf' }, randomUUID());
    const item = await items.create(
      { ...stockBody(a, 'SHELF-01'), categoryId: shelf.id },
      randomUUID(),
    );
    await categories.update(
      shelf.id,
      { status: 'retired', expectedVersion: shelf.version },
      randomUUID(),
    );
    const edited = await items.update(
      item.id,
      { name: 'Shelf item', categoryId: shelf.id, expectedVersion: item.version },
      randomUUID(),
    );
    expect(edited).toMatchObject({ name: 'Shelf item', categoryId: shelf.id });
    // The same category id in capitals is still no move.
    const again = await items.update(
      item.id,
      { name: 'Shelf item 2', categoryId: shelf.id.toUpperCase(), expectedVersion: edited.version },
      randomUUID(),
    );
    expect(again).toMatchObject({ name: 'Shelf item 2', categoryId: shelf.id });
  });

  it('a replay shows the item with the grants the caller holds now', async () => {
    const item = await items.create(
      { ...serviceBody(a, 'SRV-REPLAY'), standardCost: '75.00' },
      randomUUID(),
    );
    const key = randomUUID();
    const rename = { name: 'Renamed service', expectedVersion: item.version };
    expect(await items.update(item.id, rename, key)).toMatchObject({ standardCost: '75.00' });
    current.grants = new Map([
      ['catalogue.read', 'all'],
      ['catalogue.write', 'all'],
    ]);
    const replay = await items.update(item.id, rename, key);
    expect(replay).toMatchObject({ id: item.id, name: 'Renamed service' });
    expect(replay).not.toHaveProperty('standardCost');
    expect(replay).not.toHaveProperty('unitCostNpr');
    expect(replay.can).toEqual({ edit: true, price: false, retire: true, restore: false });
  });

  it("a replay answers the stored result, not another editor's later change", async () => {
    const item = await items.create(serviceBody(a, 'SRV-STORED'), randomUUID());
    const key = randomUUID();
    const rename = { name: 'Stored rename', expectedVersion: item.version };
    const first = await items.update(item.id, rename, key);
    await items.retire(item.id, { expectedVersion: first.version }, randomUUID());
    const replay = await items.update(item.id, rename, key);
    expect(replay).toMatchObject({
      name: 'Stored rename',
      status: 'active',
      version: first.version,
      retiredAt: null,
    });
  });
});
