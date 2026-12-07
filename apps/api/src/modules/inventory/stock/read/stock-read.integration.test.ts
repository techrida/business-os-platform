// Integration test of the stock reads on a real Postgres (P7 unit S23): the on-hand list, the movement list with its
// running balance, item availability and the availability port, with their filters, paging, entity scoping and the
// value hidden without inventory.cost.read. Real: migrations, bos_app queries, StockLedgerService and the balance
// and cost triggers (stock is posted through the ledger). Faked: the caller (no HTTP request).
// Run: pnpm --filter @bos/api exec vitest run src/modules/inventory/stock/read/stock-read.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import type { ListStockMovementsQuery, ListStockQuery } from '@bos/contracts';
import { createStaffUser, createTenantWithEntity } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { NotFoundException } from '@nestjs/common';
import { sql, type SQL } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../../../platform/audit/audit.service';
import type { Principal } from '../../../../platform/authz/principal';
import type { Db } from '../../../../platform/db/db.module';
import {
  type Actor,
  type DbTransaction,
  systemActor,
  type TxScope,
  withTx,
} from '../../../../platform/db/tx';
import { EventsService } from '../../../../platform/events/events.service';
import { CatalogueItemsService } from '../../../catalogue/catalogue-items.service';
import { kathmanduDay } from '../../../quotations/reference/reference.types';
import { NoopSerialRegisterAdapter } from '../../ports/noop-serial-register.adapter';
import { StockLedgerService } from '../stock-ledger.service';
import type { StockDocumentRef, StockPlace } from '../stock-ledger.types';
import { StockAvailabilityAdapter } from './stock-availability.adapter';
import { StockReadService } from './stock-read.service';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let testDb: TestDatabase;
let appPool: Pool;
let ownerPool: Pool;
let db: Db;
let scopeA: TxScope;
let scopeB: TxScope;
let userId = '';
let userName = '';
const ids = { unit: '', category: '', cab: '', rtr: '', sup: '', w1: '', w2: '' };
const place: Record<'w1Main' | 'w1Quarantine' | 'w1Shelf' | 'w2Main', StockPlace> = {
  w1Main: { warehouseId: '', locationId: '', batchId: null },
  w1Quarantine: { warehouseId: '', locationId: '', batchId: null },
  w1Shelf: { warehouseId: '', locationId: '', batchId: null },
  w2Main: { warehouseId: '', locationId: '', batchId: null },
};

const READ: Principal['grants'] = new Map([['inventory.stock.read', 'all']]);
const COST: Principal['grants'] = new Map([
  ['inventory.stock.read', 'all'],
  ['inventory.cost.read', 'all'],
]);
/** Who calls: a staff user of entity A, unless a test changes it. */
const current: { scope: TxScope; grants: Principal['grants'] } = {
  scope: { tenantId: '', organizationId: '' },
  grants: COST,
};
const caller = {
  current: () => ({
    scope: current.scope,
    actor: { kind: 'user' as const, id: userId, correlationId: 'test-corr' },
    principal: {
      userId,
      zitadelUserId: 'z-user-1',
      ...current.scope,
      orgKind: 'staff',
      partyId: null,
      idpOrgId: 'unused',
      roles: [],
      departmentId: null,
      status: 'active',
      grants: current.grants,
    } satisfies Principal,
  }),
};

const ledger = new StockLedgerService(new NoopSerialRegisterAdapter());
let reads: StockReadService;
let adapter: StockAvailabilityAdapter;

const userActor = (): Actor => ({ kind: 'user', id: userId, correlationId: 'test' });
const today = () => kathmanduDay(new Date());
const doc = (sourceType: StockDocumentRef['sourceType']): StockDocumentRef => ({
  sourceType,
  sourceId: randomUUID(),
  occurredOn: today(),
});
const post = <T>(fn: (tx: DbTransaction) => Promise<T>): Promise<T> =>
  withTx(db, scopeA, userActor(), fn);
/** A list query as the controller parses it (no filter, first page of 25). */
const stockQuery = (q: Partial<ListStockQuery> = {}): ListStockQuery => ({
  limit: 25,
  offset: 0,
  ...q,
});
const movementQuery = (q: Partial<ListStockMovementsQuery> = {}): ListStockMovementsQuery => ({
  limit: 25,
  offset: 0,
  ...q,
});

/** Runs a fixture insert as the system (the audit triggers need an actor) and answers the new row's id. */
async function fixtureId(query: SQL, scope: TxScope = scopeA): Promise<string> {
  return withTx(db, scope, systemActor('test'), async (tx) => {
    const result = await tx.execute<{ id: string }>(query);
    return result.rows[0]?.id ?? '';
  });
}

async function item(code: string, name: string, itemType: 'stock' | 'service'): Promise<string> {
  return fixtureId(
    sql`INSERT INTO app.catalog_items (tenant_id, code, name, item_type, tracking, unit_id, category_id)
        VALUES (${scopeA.tenantId}, ${code}, ${name}, ${itemType}, 'none', ${ids.unit},
                ${itemType === 'stock' ? ids.category : null}) RETURNING id`,
  );
}

async function warehouse(code: string, name: string): Promise<string> {
  return fixtureId(
    sql`INSERT INTO app.warehouses (tenant_id, organization_id, code, name, is_default)
        VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, ${code}, ${name}, false) RETURNING id`,
  );
}

async function location(warehouseId: string, code: string, kind: string): Promise<StockPlace> {
  const locationId = await fixtureId(
    sql`INSERT INTO app.warehouse_locations (tenant_id, organization_id, warehouse_id, code, name, kind)
        VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, ${warehouseId}, ${code}, ${code}, ${kind})
        RETURNING id`,
  );
  return { warehouseId, locationId, batchId: null };
}

function receive(itemId: string, quantity: string, valueNpr: string, at: StockPlace) {
  return post((tx) =>
    ledger.postIn(tx, scopeA, userActor(), doc('receipt'), [
      {
        sourceLineId: randomUUID(),
        movementType: 'receipt',
        itemId,
        place: at,
        quantity,
        valueNpr,
      },
    ]),
  );
}

function deliver(itemId: string, quantity: string, at: StockPlace) {
  return post((tx) =>
    ledger.postOut(tx, scopeA, userActor(), doc('delivery_order'), [
      { sourceLineId: randomUUID(), movementType: 'delivery', itemId, place: at, quantity },
    ]),
  );
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appNoRlsUrl, max: 4 });
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 1 });
  db = drizzle({ client: appPool });

  const tenant = await createTenantWithEntity(appPool);
  scopeA = { tenantId: tenant.tenantId, organizationId: tenant.organizationId };
  const entityB = randomUUID();
  scopeB = { tenantId: scopeA.tenantId, organizationId: entityB };
  await fixtureId(
    sql`INSERT INTO app.organizations (id, tenant_id, organization_id, name, code, legal_name, is_default)
        VALUES (${entityB}, ${scopeA.tenantId}, ${entityB}, 'B', ${`B-${entityB}`}, 'B', false)`,
    scopeB,
  );
  ({ userId } = await createStaffUser(appPool, { ...scopeA, idpOrgId: tenant.idpOrgId }));
  const { rows } = await ownerPool.query<{ display_name: string | null; email: string | null }>(
    'SELECT display_name, email FROM app.users WHERE id = $1',
    [userId],
  );
  userName = rows[0]?.display_name ?? rows[0]?.email ?? 'Unknown user';

  ids.unit = await fixtureId(
    sql`INSERT INTO app.sales_units (tenant_id, code) VALUES (${scopeA.tenantId}, 'pcs') RETURNING id`,
  );
  ids.category = await fixtureId(
    sql`INSERT INTO app.catalog_categories (tenant_id, code, name)
        VALUES (${scopeA.tenantId}, 'HW', 'Hardware') RETURNING id`,
  );
  ids.cab = await item('CAB', 'Cable', 'stock');
  ids.rtr = await item('RTR', 'Router', 'stock');
  ids.sup = await item('SUP', 'Support', 'service');
  ids.w1 = await warehouse('W1', 'Main store');
  ids.w2 = await warehouse('W2', 'Branch');
  place.w1Main = await location(ids.w1, 'MAIN', 'storage');
  place.w1Quarantine = await location(ids.w1, 'QUARANTINE', 'quarantine');
  place.w1Shelf = await location(ids.w1, 'SHELF', 'storage');
  place.w2Main = await location(ids.w2, 'MAIN', 'storage');

  await receive(ids.cab, '10', '1000.00', place.w1Main);
  await receive(ids.cab, '4', '400.00', place.w1Quarantine);
  await receive(ids.cab, '3', '300.00', place.w2Main);
  await receive(ids.rtr, '2', '5000.00', place.w1Shelf);
  await deliver(ids.cab, '2', place.w1Main);
  await post((tx) =>
    ledger.reserve(
      tx,
      scopeA,
      userActor(),
      { sourceType: 'delivery_order', sourceId: randomUUID() },
      [{ sourceLineId: randomUUID(), itemId: ids.cab, place: place.w1Main, quantity: '3' }],
    ),
  );

  reads = new StockReadService(db, caller);
  adapter = new StockAvailabilityAdapter(db);
});

beforeEach(() => {
  current.scope = scopeA;
  current.grants = COST;
});

afterAll(async () => {
  await appPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
});

describe('stock reads', () => {
  it('lists stock per place with reserved and available', async () => {
    const { rows, total } = await reads.listStock(stockQuery());
    expect(total).toBe(4);
    expect(
      rows.map((r) => [
        r.itemCode,
        r.warehouseCode,
        r.locationCode,
        r.quantity,
        r.reserved,
        r.available,
      ]),
    ).toEqual([
      ['CAB', 'W1', 'MAIN', '8.0000', '3.0000', '5.0000'],
      ['CAB', 'W1', 'QUARANTINE', '4.0000', '0.0000', '0.0000'],
      ['CAB', 'W2', 'MAIN', '3.0000', '0.0000', '3.0000'],
      ['RTR', 'W1', 'SHELF', '2.0000', '0.0000', '2.0000'],
    ]);
    expect(rows[1]).toMatchObject({
      locationKind: 'quarantine',
      unitCode: 'pcs',
      itemName: 'Cable',
    });
  });
  it('shows value only with inventory.cost.read', async () => {
    current.grants = READ;
    const hidden = await reads.listStock(stockQuery());
    expect(hidden.rows.some((r) => 'valueNpr' in r)).toBe(false);

    current.grants = COST;
    const { rows } = await reads.listStock(stockQuery());
    const value = (code: string, location: string, warehouseCode = 'W1') =>
      rows.find(
        (r) =>
          r.itemCode === code && r.locationCode === location && r.warehouseCode === warehouseCode,
      )?.valueNpr;
    expect(value('CAB', 'MAIN')).toBe('800.00');
    expect(value('RTR', 'SHELF')).toBe('5000.00');
  });

  it('lists movements newest first with document numbers and a running balance for one item', async () => {
    const all = await reads.listMovements(movementQuery());
    expect(all.total).toBe(5);
    expect(all.rows).toHaveLength(5);
    expect(all.rows[0]).toMatchObject({
      movementType: 'delivery',
      sourceType: 'delivery_order',
      itemCode: 'CAB',
      quantity: '-2.0000',
      warehouseCode: 'W1',
      locationCode: 'MAIN',
      createdByName: userName,
    });
    expect(all.rows.every((r) => r.sourceNumber === null)).toBe(true);
    expect(all.rows.some((r) => 'runningQuantity' in r)).toBe(false);

    const cab = await reads.listMovements(movementQuery({ itemId: ids.cab }));
    expect(cab.rows.map((r) => r.runningQuantity)).toEqual([
      '15.0000',
      '17.0000',
      '14.0000',
      '10.0000',
    ]);
    const inW1 = await reads.listMovements(
      movementQuery({ itemId: ids.cab, warehouseId: [ids.w1] }),
    );
    expect(inW1.rows[0]?.runningQuantity).toBe('12.0000');
  });

  it('filters movements by type, date and source and hides value without the grant', async () => {
    expect(
      (await reads.listMovements(movementQuery({ movementType: ['delivery'] }))).rows,
    ).toHaveLength(1);
    const tomorrow = kathmanduDay(new Date(Date.now() + 24 * 60 * 60 * 1000));
    expect(await reads.listMovements(movementQuery({ from: tomorrow }))).toEqual({
      rows: [],
      total: 0,
    });
    expect((await reads.listMovements(movementQuery({ to: today() }))).total).toBe(5);
    const receipts = await reads.listMovements(movementQuery({ sourceType: ['receipt'] }));
    expect(receipts.total).toBe(4);

    current.grants = READ;
    const hidden = await reads.listMovements(movementQuery());
    expect(hidden.rows.some((r) => 'valueNpr' in r)).toBe(false);

    current.grants = COST;
    const shown = await reads.listMovements(movementQuery());
    expect(shown.rows[0]).toMatchObject({ movementType: 'delivery', valueNpr: '-200.00' });
    expect(shown.rows.some((r) => 'runningQuantity' in r)).toBe(false);
  });

  it('answers item availability per warehouse over storage locations', async () => {
    const cab = await reads.itemAvailability(ids.cab);
    expect(cab).toEqual({
      itemId: ids.cab,
      warehouses: [
        {
          warehouseId: ids.w1,
          warehouseCode: 'W1',
          warehouseName: 'Main store',
          onHand: '8.0000',
          reserved: '3.0000',
          available: '5.0000',
          onOrder: '0.0000',
        },
        {
          warehouseId: ids.w2,
          warehouseCode: 'W2',
          warehouseName: 'Branch',
          onHand: '3.0000',
          reserved: '0.0000',
          available: '3.0000',
          onOrder: '0.0000',
        },
      ],
      totals: { onHand: '11.0000', reserved: '3.0000', available: '8.0000', onOrder: '0.0000' },
    });
    const zero = { onHand: '0.0000', reserved: '0.0000', available: '0.0000', onOrder: '0.0000' };
    expect(await reads.itemAvailability(ids.sup)).toEqual({
      itemId: ids.sup,
      warehouses: [],
      totals: zero,
    });
    await expect(reads.itemAvailability(randomUUID())).rejects.toBeInstanceOf(NotFoundException);

    current.scope = scopeB;
    expect(await reads.itemAvailability(ids.cab)).toEqual({
      itemId: ids.cab,
      warehouses: [],
      totals: zero,
    });
  });

  it('the availability port sums storage stock and leaves out items without stock', async () => {
    const found = await adapter.forItems(scopeA, [ids.cab, ids.rtr, ids.sup]);
    expect(found).toHaveLength(2);
    expect(found.find((r) => r.itemId === ids.cab)).toEqual({
      itemId: ids.cab,
      onHand: '11.0000',
      reserved: '3.0000',
      available: '8.0000',
    });
    const inW2 = await adapter.forItems(scopeA, [ids.cab], ids.w2);
    expect(inW2).toEqual([
      { itemId: ids.cab, onHand: '3.0000', reserved: '0.0000', available: '3.0000' },
    ]);
    expect(await adapter.forItems(scopeA, [])).toEqual([]);
    expect(await adapter.forItems(scopeB, [ids.cab])).toEqual([]);
  });

  // Lead ruling on the review: the catalogue asks the port inside its own transaction, so the adapter must reuse
  // that transaction. On a one-connection pool a second transaction could never get a connection.
  it('serves catalogue reads through the real adapter on a single connection', async () => {
    const onePool = new Pool({
      connectionString: testDb.appNoRlsUrl,
      max: 1,
      connectionTimeoutMillis: 5_000,
    });
    try {
      const oneDb = drizzle({ client: onePool });
      current.grants = new Map([
        ['catalogue.read', 'all'],
        ['inventory.stock.read', 'all'],
      ]);
      const catalogue = new CatalogueItemsService(
        oneDb,
        caller,
        new AuditService(oneDb),
        new EventsService(),
        new StockAvailabilityAdapter(oneDb),
      );
      const { rows } = await catalogue.list({ q: 'CAB', limit: 25, offset: 0 });
      expect(rows.find((r) => r.id === ids.cab)?.availableQuantity).toBe('8.0000');
      expect((await catalogue.get(ids.cab)).availableQuantity).toBe('8.0000');
    } finally {
      await onePool.end();
    }
  }, 20_000);

  // Last in the file: it delivers all the routers, which the other tests' expectations do not include.
  it('filters by warehouse, location, category, search and stock on hand, and pages', async () => {
    expect((await reads.listStock(stockQuery({ warehouseId: [ids.w2] }))).rows).toHaveLength(1);
    const quarantine = await reads.listStock(
      stockQuery({ locationId: [place.w1Quarantine.locationId] }),
    );
    expect(quarantine.rows.map((r) => r.locationCode)).toEqual(['QUARANTINE']);
    const search = await reads.listStock(stockQuery({ q: 'rout' }));
    expect(search.rows.map((r) => r.itemCode)).toEqual(['RTR']);
    const emptyCategory = await fixtureId(
      sql`INSERT INTO app.catalog_categories (tenant_id, code, name)
        VALUES (${scopeA.tenantId}, 'EMPTY', 'Empty') RETURNING id`,
    );
    const none = await reads.listStock(stockQuery({ categoryId: [emptyCategory] }));
    expect(none).toEqual({ rows: [], total: 0 });

    const page = await reads.listStock(stockQuery({ limit: 2, offset: 2 }));
    expect(page.total).toBe(4);
    expect(page.rows.map((r) => `${r.itemCode} ${r.warehouseCode} ${r.locationCode}`)).toEqual([
      'CAB W2 MAIN',
      'RTR W1 SHELF',
    ]);

    await deliver(ids.rtr, '2', place.w1Shelf);
    const withStock = await reads.listStock(stockQuery({ onlyAvailable: 'true' }));
    expect(withStock.rows.map((r) => r.itemCode)).not.toContain('RTR');
    const all = await reads.listStock(stockQuery({ onlyAvailable: 'false' }));
    expect(all.rows.find((r) => r.itemCode === 'RTR')?.quantity).toBe('0.0000');
  });
});
