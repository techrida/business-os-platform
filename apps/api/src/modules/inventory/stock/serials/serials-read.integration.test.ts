// Integration test of the serial and batch reads (P7 unit S24) on a real Postgres: the unit list with filters, paging
// and cost only with the grant; one unit with its receipt, customer and history; the batch list with the quantity in
// stock. Units are posted through StockLedgerService with the real register; the caller is faked.
// Run: pnpm --filter @bos/api exec vitest run src/modules/inventory/stock/serials/serials-read.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import { ListStockBatchesQuerySchema, ListStockSerialsQuerySchema } from '@bos/contracts';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { HttpException } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import type { Principal } from '../../../../platform/authz/principal';
import {
  type Actor,
  type DbTransaction,
  systemActor,
  type TxScope,
  withTx,
} from '../../../../platform/db/tx';
import {
  seedQuotationFixture,
  type QuotationFixture,
  type QuotationFixtureDb,
} from '../../../quotations/drafting/quotation.fixture';
import { kathmanduDay } from '../../../quotations/reference/reference.types';
import { BatchesReadService } from '../batches/batches-read.service';
import { StockLedgerService } from '../stock-ledger.service';
import type { StockDocumentRef, StockPlace } from '../stock-ledger.types';
import {
  insertConfirmedSalesOrder,
  insertDeliveryOrderLine,
} from '../../deliveries/testing/delivery-order-fixture';
import { SerialRegisterService } from './serial-register.service';
import type { SerialsReadCaller } from './serials-read.caller';
import { SerialsReadService } from './serials-read.service';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let testDb: TestDatabase;
let appPool: Pool;
let db: QuotationFixtureDb;
let f: QuotationFixture;
let scopeA: TxScope;
let scopeB: TxScope;
let unitId = '';
let categoryId = '';
const ledger = new StockLedgerService(new SerialRegisterService());
let main: StockPlace;
let mainB: StockPlace;

const STOCK_READ: Principal['grants'] = new Map([['inventory.stock.read', 'all']]);
const WITH_COST: Principal['grants'] = new Map([
  ['inventory.stock.read', 'all'],
  ['inventory.cost.read', 'all'],
]);
const current: { scope: TxScope; grants: Principal['grants'] } = {
  scope: { tenantId: '', organizationId: '' },
  grants: STOCK_READ,
};
const caller = {
  current: () => ({
    scope: current.scope,
    actor: { kind: 'user' as const, id: f.ownerUserId, correlationId: 'test-corr' },
    principal: {
      userId: f.ownerUserId,
      zitadelUserId: 'z-user-1',
      ...current.scope,
      orgKind: 'staff' as const,
      partyId: null,
      idpOrgId: 'unused',
      roles: [],
      departmentId: null,
      status: 'active' as const,
      grants: current.grants,
    } satisfies Principal,
  }),
} as unknown as SerialsReadCaller;
let serials: SerialsReadService;
let batches: BatchesReadService;

const userActor = (): Actor => ({
  kind: 'user',
  id: f.ownerUserId,
  correlationId: `test-${randomUUID()}`,
});
const run = <T>(fn: (tx: DbTransaction) => Promise<T>, scope: TxScope = scopeA): Promise<T> =>
  withTx(db, scope, userActor(), fn);
const today = () => kathmanduDay(new Date());
const plusDays = (days: number): string => {
  const d = new Date(`${today()}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};
const doc = (sourceType: StockDocumentRef['sourceType']): StockDocumentRef => ({
  sourceType,
  sourceId: randomUUID(),
  occurredOn: today(),
});

async function insertId(scope: TxScope, query: ReturnType<typeof sql>): Promise<string> {
  return withTx(db, scope, systemActor('test'), async (tx) => {
    const result = await tx.execute<{ id: string }>(query);
    return result.rows[0]?.id ?? '';
  });
}

function newItem(tracking: 'serial' | 'batch'): Promise<string> {
  const code = `I-${randomUUID().slice(0, 8)}`;
  return insertId(
    scopeA,
    sql`INSERT INTO app.catalog_items (tenant_id, code, name, item_type, tracking, unit_id, category_id)
        VALUES (${scopeA.tenantId}, ${code}, ${code}, 'stock', ${tracking}, ${unitId}, ${categoryId}) RETURNING id`,
  );
}

async function newPlace(scope: TxScope): Promise<StockPlace> {
  const warehouseId = await insertId(
    scope,
    sql`INSERT INTO app.warehouses (tenant_id, organization_id, code, name, is_default)
        VALUES (${scope.tenantId}, ${scope.organizationId}, 'W1', 'W1', true) RETURNING id`,
  );
  const locationId = await insertId(
    scope,
    sql`INSERT INTO app.warehouse_locations (tenant_id, organization_id, warehouse_id, code, name, kind)
        VALUES (${scope.tenantId}, ${scope.organizationId}, ${warehouseId}, 'MAIN', 'MAIN', 'storage') RETURNING id`,
  );
  return { warehouseId, locationId, batchId: null };
}

/** Receives new serial units on one receipt line; answers serial number to id. */
async function receiveUnits(
  itemId: string,
  units: [string, string][],
  options: { vendorWarrantyUntil?: string; scope?: TxScope; place?: StockPlace } = {},
): Promise<Map<string, string>> {
  const scope = options.scope ?? scopeA;
  const value = units.reduce((sum, [, cost]) => sum + Number(cost), 0).toFixed(2);
  const [posted] = await run(
    (tx) =>
      ledger.postIn(tx, scope, userActor(), doc('receipt'), [
        {
          sourceLineId: randomUUID(),
          movementType: 'receipt',
          itemId,
          place: options.place ?? main,
          quantity: String(units.length),
          valueNpr: value,
          newSerials: units.map(([serialNo, costNpr]) => ({ serialNo, costNpr })),
          ...(options.vendorWarrantyUntil
            ? { vendorWarrantyUntil: options.vendorWarrantyUntil }
            : {}),
        },
      ]),
    scope,
  );
  return new Map((posted?.serials ?? []).map((s) => [s.serialNo, s.serialId]));
}

const idOf = (map: Map<string, string>, serialNo: string): string => {
  const id = map.get(serialNo);
  if (!id) throw new Error(`no unit ${serialNo}`);
  return id;
};

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appNoRlsUrl, max: 8 });
  appPool.on('error', () => undefined);
  db = drizzle({ client: appPool });
  f = await seedQuotationFixture(db);
  scopeA = { tenantId: f.tenantId, organizationId: f.entityId };
  scopeB = { tenantId: f.tenantId, organizationId: f.otherEntityId };
  current.scope = scopeA;
  unitId = await insertId(
    scopeA,
    sql`SELECT id FROM app.sales_units WHERE tenant_id = ${scopeA.tenantId} AND code = 'pcs'`,
  );
  categoryId = await insertId(
    scopeA,
    sql`INSERT INTO app.catalog_categories (tenant_id, code, name)
        VALUES (${scopeA.tenantId}, 'HW', 'Hardware') RETURNING id`,
  );
  main = await newPlace(scopeA);
  mainB = await newPlace(scopeB);
  serials = new SerialsReadService(db, caller);
  batches = new BatchesReadService(db, caller);
});

afterAll(async () => {
  await appPool?.end();
  await testDb?.drop();
});

describe('lists serial units with filters and paging, cost only with the grant', () => {
  it('lists serial units with filters and paging, cost only with the grant', async () => {
    current.grants = STOCK_READ;
    const item = await newItem('serial');
    await receiveUnits(item, [['SN-1', '100.00']], { vendorWarrantyUntil: plusDays(10) });
    const ids = await receiveUnits(item, [
      ['SN-2', '150.00'],
      ['SN-3', '200.00'],
    ]);
    await run((tx) =>
      ledger.postOut(tx, scopeA, userActor(), doc('stock_issue'), [
        {
          sourceLineId: randomUUID(),
          movementType: 'issue',
          itemId: item,
          place: main,
          quantity: '1',
          serialIds: [idOf(ids, 'SN-3')],
        },
      ]),
    );
    const list = (query: Record<string, unknown>) =>
      serials.list(ListStockSerialsQuerySchema.parse({ itemId: item, ...query }));

    const inStock = await list({ status: ['in_stock'] });
    expect(inStock.total).toBe(2);
    expect(inStock.rows.map((r) => r.serialNo)).toEqual(['SN-1', 'SN-2']);
    const found = await list({ q: 'sn-2' });
    expect(found.rows.map((r) => r.serialNo)).toEqual(['SN-2']);
    const page = await list({ limit: '1', offset: '1' });
    expect(page.rows).toHaveLength(1);
    expect(page.total).toBe(3);
    expect(page.rows[0]?.serialNo).toBe('SN-2');

    const all = await list({});
    for (const row of all.rows) expect(row).not.toHaveProperty('costNpr');
    current.grants = WITH_COST;
    const costed = await list({});
    expect(costed.rows.map((r) => [r.serialNo, r.costNpr])).toEqual([
      ['SN-1', '100.00'],
      ['SN-2', '150.00'],
      ['SN-3', '200.00'],
    ]);
    current.grants = STOCK_READ;

    const warranty = await list({ warrantyEndsBy: plusDays(30) });
    expect(warranty.rows.map((r) => [r.serialNo, r.vendorWarrantyUntil])).toEqual([
      ['SN-1', plusDays(10)],
    ]);
  });
});

describe('shows one unit with its receipt, customer, delivery order and history', () => {
  it('shows one unit with its receipt, customer, delivery order and history', async () => {
    current.grants = STOCK_READ;
    const order = await run((tx) =>
      insertConfirmedSalesOrder(
        tx,
        scopeA,
        {
          customerPartyId: f.customerPartyId,
          opportunityId: f.opportunityId,
          taxCodeId: f.taxCodeVat13Id,
        },
        [{ quantity: '1', supplyKind: 'goods' }],
      ),
    );
    const item = await newItem('serial');
    const fixture = await run((tx) =>
      insertDeliveryOrderLine(tx, scopeA, {
        salesOrderId: order.salesOrderId,
        itemId: item,
        warehouseId: main.warehouseId,
        createdBy: f.ownerUserId,
      }),
    );
    const sn1 = idOf(await receiveUnits(item, [['SN-1', '100.00']]), 'SN-1');
    await run(async (tx) => {
      await ledger.reserve(
        tx,
        scopeA,
        userActor(),
        { sourceType: 'delivery_order', sourceId: fixture.deliveryOrderId },
        [
          {
            sourceLineId: fixture.deliveryOrderLineId,
            itemId: item,
            place: main,
            quantity: '1',
            serialIds: [sn1],
          },
        ],
      );
      await tx.execute(
        sql`INSERT INTO app.delivery_order_serials (tenant_id, organization_id, delivery_order_line_id, serial_id)
            VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, ${fixture.deliveryOrderLineId}, ${sn1})`,
      );
    });

    const reservedView = await serials.get(sn1);
    expect(reservedView).toMatchObject({
      serialNo: 'SN-1',
      status: 'reserved',
      customerPartyId: null,
      salesOrderId: null,
      deliveryOrderId: fixture.deliveryOrderId,
      deliveryOrderNumber: null,
    });
    expect(reservedView.customerName).toBeNull();
    expect(reservedView.events.map((e) => [e.documentType, e.fromStatus, e.toStatus])).toEqual([
      ['receipt', null, 'in_stock'],
      ['delivery_order', 'in_stock', 'reserved'],
    ]);

    await run((tx) =>
      ledger.postOut(
        tx,
        scopeA,
        userActor(),
        { sourceType: 'delivery_order', sourceId: fixture.deliveryOrderId, occurredOn: today() },
        [
          {
            sourceLineId: fixture.deliveryOrderLineId,
            movementType: 'delivery',
            itemId: item,
            place: main,
            quantity: '1',
            fromReservation: true,
            serialIds: [sn1],
            delivery: {
              customerPartyId: f.customerPartyId,
              salesOrderId: order.salesOrderId,
              projectId: null,
              deliveryOrderLineId: fixture.deliveryOrderLineId,
              customerWarrantyUntil: '2027-12-31',
            },
          },
        ],
      ),
    );

    const view = await serials.get(sn1);
    expect(view).toMatchObject({
      serialNo: 'SN-1',
      status: 'delivered',
      locationId: null,
      customerPartyId: f.customerPartyId,
      salesOrderId: order.salesOrderId,
      salesOrderNumber: order.number,
      customerWarrantyUntil: '2027-12-31',
      deliveryOrderId: fixture.deliveryOrderId,
      deliveryOrderNumber: null,
    });
    expect(view.customerName).toEqual(expect.any(String));
    expect(view).not.toHaveProperty('costNpr');
    expect(view.events.map((e) => [e.documentType, e.fromStatus, e.toStatus])).toEqual([
      ['receipt', null, 'in_stock'],
      ['delivery_order', 'in_stock', 'reserved'],
      ['delivery_order', 'reserved', 'delivered'],
    ]);
    for (const event of view.events) {
      expect(event.changedByName).toEqual(expect.any(String));
      expect(event.changedByName).not.toBe('');
    }

    const inB = idOf(
      await receiveUnits(item, [['SN-B', '10.00']], { scope: scopeB, place: mainB }),
      'SN-B',
    );
    let refused: unknown;
    try {
      await serials.get(inB);
    } catch (error) {
      refused = error;
    }
    expect(refused).toBeInstanceOf(HttpException);
    expect((refused as HttpException).getStatus()).toBe(404);
    expect((refused as HttpException).getResponse()).toMatchObject({
      message: 'Serial number not found',
    });
  });
});

describe('lists batches with the quantity in stock', () => {
  it('lists batches with the quantity in stock', async () => {
    const item = await newItem('batch');
    const [b1, b2] = await run(async (tx) => [
      await ledger.ensureBatch(tx, scopeA, item, {
        batchNo: 'B-1',
        expiryOn: plusDays(20),
        manufacturedOn: null,
        vendorId: null,
      }),
      await ledger.ensureBatch(tx, scopeA, item, {
        batchNo: 'B-2',
        expiryOn: null,
        manufacturedOn: null,
        vendorId: null,
      }),
    ]);
    const at = (batchId: string | undefined): StockPlace => ({ ...main, batchId: batchId ?? null });
    await run((tx) =>
      ledger.postIn(tx, scopeA, userActor(), doc('receipt'), [
        {
          sourceLineId: randomUUID(),
          movementType: 'receipt',
          itemId: item,
          place: at(b1),
          quantity: '5',
          valueNpr: '50.00',
        },
        {
          sourceLineId: randomUUID(),
          movementType: 'receipt',
          itemId: item,
          place: at(b2),
          quantity: '3',
          valueNpr: '30.00',
        },
      ]),
    );
    await run((tx) =>
      ledger.postOut(tx, scopeA, userActor(), doc('stock_issue'), [
        {
          sourceLineId: randomUUID(),
          movementType: 'issue',
          itemId: item,
          place: at(b1),
          quantity: '2',
        },
      ]),
    );
    const list = (query: Record<string, unknown>) =>
      batches.list(ListStockBatchesQuerySchema.parse({ itemId: item, ...query }));
    const all = await list({});
    expect(all.total).toBe(2);
    expect(all.rows.map((r) => [r.batchNo, r.quantity, r.expiryOn])).toEqual([
      ['B-1', '3.0000', plusDays(20)],
      ['B-2', '3.0000', null],
    ]);
    const expiring = await list({ expiringBefore: plusDays(30) });
    expect(expiring.rows.map((r) => r.batchNo)).toEqual(['B-1']);
  });
});
