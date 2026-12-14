// Integration test of the delivery order documents (P7 unit S28) on a real Postgres: create from a confirmed
// order (address, project, warranty, idempotency, refusals), the undelivered quantity, entity scoping, the list
// and plan, and an edit with the current version. Real: migrations, the app pool, the service, StockLedgerService,
// NumberingService and AuditService. Faked: the caller (no HTTP request).
// Run: pnpm --filter @bos/api exec vitest run src/modules/inventory/deliveries/delivery-orders.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import { ListDeliveryOrdersQuerySchema } from '@bos/contracts';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { HttpException } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../../platform/audit/audit.service';
import type { Principal } from '../../../platform/authz/principal';
import {
  type Actor,
  type DbTransaction,
  systemActor,
  type TxScope,
  withTx,
} from '../../../platform/db/tx';
import { NumberingService } from '../../../platform/settings/numbering.service';
import {
  seedQuotationFixture,
  type QuotationFixture,
  type QuotationFixtureDb,
} from '../../quotations/drafting/quotation.fixture';
import { SerialRegisterService } from '../stock/serials/serial-register.service';
import { StockLedgerService } from '../stock/stock-ledger.service';
import { sourceNumbers } from '../stock/source-numbers';
import { DeliveryOrdersService } from './delivery-orders.service';
import {
  insertConfirmedSalesOrder,
  insertDeliveryOrderLine,
} from './testing/delivery-order-fixture';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let testDb: TestDatabase;
let appPool: Pool;
let ownerPool: Pool;
let db: QuotationFixtureDb;
let f: QuotationFixture;
let scopeA: TxScope;
let scopeB: TxScope;
let unitId = '';
let categoryId = '';
let warehouseId = '';
let mainId = '';
let otherWarehouseId = '';
let cab = '';
let lap = '';
let svc = '';
let lotUnitId = '';
let lotItem = '';

const READ_PREPARE: Principal['grants'] = new Map([
  ['inventory.stock.read', 'all'],
  ['inventory.delivery.prepare', 'all'],
]);
const PREPARE_ONLY: Principal['grants'] = new Map([['inventory.delivery.prepare', 'all']]);
const WITH_COST: Principal['grants'] = new Map([
  ['inventory.stock.read', 'all'],
  ['inventory.delivery.prepare', 'all'],
  ['inventory.cost.read', 'all'],
]);
const current: { scope: TxScope; grants: Principal['grants'] } = {
  scope: { tenantId: '', organizationId: '' },
  grants: READ_PREPARE,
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
} as unknown as ConstructorParameters<typeof DeliveryOrdersService>[1];
const ledger = new StockLedgerService(new SerialRegisterService());
let service: DeliveryOrdersService;

const userActor = (): Actor => ({
  kind: 'user',
  id: f.ownerUserId,
  correlationId: `test-${randomUUID()}`,
});
const run = <T>(fn: (tx: DbTransaction) => Promise<T>, scope: TxScope = scopeA): Promise<T> =>
  withTx(db, scope, userActor(), fn);

async function failure(
  promise: Promise<unknown>,
): Promise<{ status?: number; code?: string | undefined; message: string }> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof HttpException) {
      const body = error.getResponse() as { code?: string; message?: string };
      return { status: error.getStatus(), code: body.code, message: body.message ?? '' };
    }
    return { message: error instanceof Error ? error.message : String(error) };
  }
  throw new Error('expected a failure');
}

async function insertId(scope: TxScope, query: ReturnType<typeof sql>): Promise<string> {
  return withTx(db, scope, systemActor('test'), async (tx) => {
    const result = await tx.execute<{ id: string }>(query);
    return result.rows[0]?.id ?? '';
  });
}

function newItem(input: {
  code: string;
  tracking?: 'none' | 'serial' | 'batch';
  itemType?: 'stock' | 'service';
  warrantyMonths?: number | null;
}): Promise<string> {
  const code = `${input.code}-${randomUUID().slice(0, 8)}`;
  return insertId(
    scopeA,
    sql`INSERT INTO app.catalog_items (tenant_id, code, name, item_type, tracking, unit_id, category_id, warranty_months)
        VALUES (${scopeA.tenantId}, ${code}, ${code}, ${input.itemType ?? 'stock'},
                ${input.tracking ?? 'none'}, ${unitId}, ${categoryId}, ${input.warrantyMonths ?? null}) RETURNING id`,
  );
}

const seed = (): { customerPartyId: string; opportunityId: string; taxCodeId: string } => ({
  customerPartyId: f.customerPartyId,
  opportunityId: f.opportunityId,
  taxCodeId: f.taxCodeVat13Id,
});

async function auditActions(entityId: string): Promise<string[]> {
  const { rows } = await ownerPool.query<{ action: string }>(
    "SELECT action FROM audit.audit_events WHERE entity_id = $1 AND action LIKE 'inventory.delivery.%' ORDER BY occurred_at, action",
    [entityId],
  );
  return rows.map((r) => r.action);
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appNoRlsUrl, max: 8 });
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  appPool.on('error', () => undefined);
  ownerPool.on('error', () => undefined);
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
  warehouseId = await insertId(
    scopeA,
    sql`INSERT INTO app.warehouses (tenant_id, organization_id, code, name, is_default)
        VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, 'W1', 'W1', true) RETURNING id`,
  );
  mainId = await insertId(
    scopeA,
    sql`INSERT INTO app.warehouse_locations (tenant_id, organization_id, warehouse_id, code, name, kind)
        VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, ${warehouseId}, 'MAIN', 'MAIN', 'storage') RETURNING id`,
  );
  otherWarehouseId = await insertId(
    scopeA,
    sql`INSERT INTO app.warehouses (tenant_id, organization_id, code, name, is_default)
        VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, 'W2', 'W2', false) RETURNING id`,
  );
  await insertId(
    scopeA,
    sql`INSERT INTO app.warehouse_locations (tenant_id, organization_id, warehouse_id, code, name, kind)
        VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, ${otherWarehouseId}, 'SECOND', 'SECOND', 'storage') RETURNING id`,
  );
  cab = await newItem({ code: 'CAB', warrantyMonths: 12 });
  lap = await newItem({ code: 'LAP', tracking: 'serial' });
  svc = await newItem({ code: 'SVC', itemType: 'service' });
  lotUnitId = await insertId(
    scopeA,
    sql`SELECT id FROM app.sales_units WHERE tenant_id = ${scopeA.tenantId} AND code = 'lot'`,
  );
  lotItem = await insertId(
    scopeA,
    sql`INSERT INTO app.catalog_items (tenant_id, code, name, item_type, tracking, unit_id, category_id)
        VALUES (${scopeA.tenantId}, ${`LOT-${randomUUID().slice(0, 8)}`}, 'Lot item', 'stock', 'none',
                ${lotUnitId}, ${categoryId}) RETURNING id`,
  );
  service = new DeliveryOrdersService(
    db,
    caller,
    ledger,
    new NumberingService(),
    new AuditService(db),
  );
});

afterAll(async () => {
  await appPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
});

describe('creates a draft from a confirmed order with the order address, project and warranty', () => {
  it('creates a draft from a confirmed order with the order address, project and warranty', async () => {
    const order = await run((tx) =>
      insertConfirmedSalesOrder(tx, scopeA, seed(), [
        { quantity: '10', supplyKind: 'goods', catalogItemId: cab },
        { quantity: '4', supplyKind: 'goods' },
      ]),
    );
    const projectId = await insertId(
      scopeA,
      sql`INSERT INTO app.projects (tenant_id, organization_id, code, name, origin, type,
            project_manager_user_id, customer_party_id, sales_order_id, manual_reason, created_by)
          VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, ${`P-${randomUUID().slice(0, 8)}`},
            'Delivery project', 'manual', 'service', ${f.ownerUserId}, ${f.customerPartyId},
            ${order.salesOrderId}, 'Delivery order test project', ${f.ownerUserId}) RETURNING id`,
    );
    const body = {
      salesOrderId: order.salesOrderId,
      warehouseId,
      lines: [
        { salesOrderLineId: order.lineIds[0]!, itemId: cab, quantity: '6' },
        { salesOrderLineId: order.lineIds[1]!, itemId: lap, quantity: '2' },
      ],
    };
    const key = randomUUID();
    const created = await service.create(body, key);
    expect(created).toMatchObject({
      status: 'draft',
      number: null,
      salesOrderNumber: order.number,
      projectId,
      shipTo: { line: '1 Durbar Marg', city: 'Kathmandu', country: 'NP' },
    });
    expect(created.lines.map((l) => l.warrantyMonths)).toEqual([12, null]);

    expect((await service.create(body, key)).id).toBe(created.id);
    expect(await auditActions(created.id)).toEqual(['inventory.delivery.created']);

    const changed = { ...body, lines: [body.lines[0]!] };
    expect((await failure(service.create(changed, key))).status).toBe(422);

    const draft = await run(async (tx) => {
      const one = await insertConfirmedSalesOrder(tx, scopeA, seed(), [
        { quantity: '1', supplyKind: 'goods' },
      ]);
      await tx.execute(
        sql`UPDATE app.sales_orders SET status = 'draft', number = NULL, seq = NULL, fiscal_year = NULL,
              confirmed_at = NULL WHERE id = ${one.salesOrderId}`,
      );
      return one;
    });
    const moved = await failure(
      service.create(
        {
          salesOrderId: draft.salesOrderId,
          warehouseId,
          lines: [{ salesOrderLineId: draft.lineIds[0]!, itemId: cab, quantity: '1' }],
        },
        randomUUID(),
      ),
    );
    expect(moved).toMatchObject({
      status: 409,
      code: 'invalid_transition',
      message: 'Only a confirmed sales order can be delivered.',
    });

    const serviceOrder = await run((tx) =>
      insertConfirmedSalesOrder(tx, scopeA, seed(), [
        { quantity: '1', supplyKind: 'service' },
        { quantity: '1', supplyKind: 'goods' },
      ]),
    );
    const serviceLine = await failure(
      service.create(
        {
          salesOrderId: serviceOrder.salesOrderId,
          warehouseId,
          lines: [{ salesOrderLineId: serviceOrder.lineIds[0]!, itemId: cab, quantity: '1' }],
        },
        randomUUID(),
      ),
    );
    expect(serviceLine).toMatchObject({ status: 422, code: 'unprocessable' });
    expect(serviceLine.message).toContain('Line 1 of the order is a service');

    const wrongItem = await failure(
      service.create(
        {
          salesOrderId: order.salesOrderId,
          warehouseId,
          lines: [{ salesOrderLineId: order.lineIds[0]!, itemId: lap, quantity: '1' }],
        },
        randomUUID(),
      ),
    );
    expect(wrongItem).toMatchObject({
      status: 422,
      code: 'unprocessable',
      message: 'Line 1 of the order is for another item.',
    });

    const notStock = await failure(
      service.create(
        {
          salesOrderId: order.salesOrderId,
          warehouseId,
          lines: [{ salesOrderLineId: order.lineIds[1]!, itemId: svc, quantity: '1' }],
        },
        randomUUID(),
      ),
    );
    expect(notStock).toMatchObject({ status: 422, code: 'item_not_stock' });

    // The order line is in pcs; an item whose unit is lots cannot be delivered on it (no unit conversion).
    const wrongUnit = await failure(
      service.create(
        {
          salesOrderId: order.salesOrderId,
          warehouseId,
          lines: [{ salesOrderLineId: order.lineIds[1]!, itemId: lotItem, quantity: '1' }],
        },
        randomUUID(),
      ),
    );
    expect(wrongUnit).toMatchObject({ status: 422, code: 'unprocessable' });
    expect(wrongUnit.message).toContain('Line 2 of the order');
  });
});

describe('refuses more than the undelivered quantity', () => {
  it('refuses more than the undelivered quantity', async () => {
    const order = await run((tx) =>
      insertConfirmedSalesOrder(tx, scopeA, seed(), [{ quantity: '10', supplyKind: 'goods' }]),
    );
    const lineId = order.lineIds[0]!;
    const make = (quantity: string, key = randomUUID()) =>
      service.create(
        {
          salesOrderId: order.salesOrderId,
          warehouseId,
          lines: [{ salesOrderLineId: lineId, itemId: cab, quantity }],
        },
        key,
      );

    expect(await failure(make('11'))).toMatchObject({
      status: 422,
      code: 'over_delivery',
      message: 'The delivery is more than the quantity still to deliver',
    });
    const first = await make('6');
    expect(await failure(make('5'))).toMatchObject({ code: 'over_delivery' });
    await service.cancel(first.id, { reason: 'Planned again', expectedVersion: 1 }, randomUUID());
    expect((await make('5')).status).toBe('draft');

    const raced = await run((tx) =>
      insertConfirmedSalesOrder(tx, scopeA, seed(), [{ quantity: '10', supplyKind: 'goods' }]),
    );
    const race = (key: string) =>
      service.create(
        {
          salesOrderId: raced.salesOrderId,
          warehouseId,
          lines: [{ salesOrderLineId: raced.lineIds[0]!, itemId: cab, quantity: '6' }],
        },
        key,
      );
    const settled = await Promise.allSettled([race(randomUUID()), race(randomUUID())]);
    expect(settled.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const lost = settled.find((r) => r.status === 'rejected');
    expect(
      lost && lost.status === 'rejected'
        ? ((lost.reason as HttpException).getResponse() as { code?: string })
        : {},
    ).toMatchObject({ code: 'over_delivery' });

    const fresh = await run((tx) =>
      insertConfirmedSalesOrder(tx, scopeA, seed(), [{ quantity: '10', supplyKind: 'goods' }]),
    );
    const draft = await run((tx) =>
      insertDeliveryOrderLine(tx, scopeA, {
        salesOrderId: fresh.salesOrderId,
        itemId: cab,
        warehouseId,
        createdBy: f.ownerUserId,
        quantity: '1',
      }),
    );
    let raised: unknown;
    try {
      await run((tx) =>
        tx.execute(
          sql`INSERT INTO app.delivery_order_lines (tenant_id, organization_id, delivery_order_id,
                sales_order_id, line_no, sales_order_line_id, item_id, quantity)
              VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, ${draft.deliveryOrderId},
                ${fresh.salesOrderId}, 2, ${fresh.lineIds[0]}, ${cab}, 10)`,
        ),
      );
    } catch (error) {
      raised = error;
    }
    const pgError =
      (raised as { cause?: { code?: string; constraint?: string } })?.cause ??
      (raised as { code?: string; constraint?: string });
    expect(pgError).toMatchObject({
      code: '23514',
      constraint: 'delivery_order_lines_over_delivery',
    });
  });
});

describe('a delivery order or sales order of another entity is not found', () => {
  it('a delivery order or sales order of another entity is not found', async () => {
    const order = await run((tx) =>
      insertConfirmedSalesOrder(tx, scopeA, seed(), [{ quantity: '10', supplyKind: 'goods' }]),
    );
    const draft = await run((tx) =>
      insertDeliveryOrderLine(tx, scopeA, {
        salesOrderId: order.salesOrderId,
        itemId: cab,
        warehouseId,
        createdBy: f.ownerUserId,
      }),
    );
    current.scope = scopeB;
    const notFound = { status: 404, code: 'not_found', message: 'Delivery order not found' };
    expect(await failure(service.get(draft.deliveryOrderId))).toMatchObject(notFound);
    expect(
      await failure(
        service.reserve(
          draft.deliveryOrderId,
          {
            lines: [{ lineId: draft.deliveryOrderLineId, locationId: mainId }],
            expectedVersion: 1,
          },
          randomUUID(),
        ),
      ),
    ).toMatchObject(notFound);
    expect(
      await failure(service.release(draft.deliveryOrderId, { expectedVersion: 1 }, randomUUID())),
    ).toMatchObject(notFound);
    expect(
      await failure(
        service.cancel(draft.deliveryOrderId, { reason: 'No', expectedVersion: 1 }, randomUUID()),
      ),
    ).toMatchObject(notFound);
    expect(
      await failure(
        service.update(
          draft.deliveryOrderId,
          { expectedVersion: 1, plannedOn: '2026-12-20' },
          randomUUID(),
        ),
      ),
    ).toMatchObject(notFound);
    expect(
      await failure(
        service.create(
          {
            salesOrderId: order.salesOrderId,
            warehouseId,
            lines: [{ salesOrderLineId: order.lineIds[0]!, itemId: cab, quantity: '1' }],
          },
          randomUUID(),
        ),
      ),
    ).toMatchObject({ status: 404, code: 'not_found', message: 'Sales order not found' });
    expect(await failure(service.plan({ salesOrderId: order.salesOrderId }))).toMatchObject({
      status: 404,
      message: 'Sales order not found',
    });
    expect(await failure(service.plan({ salesOrderNumber: order.number }))).toMatchObject({
      status: 404,
      message: 'Sales order not found',
    });

    current.scope = scopeA;
    const draftOrder = await run(async (tx) => {
      const one = await insertConfirmedSalesOrder(tx, scopeA, seed(), [
        { quantity: '1', supplyKind: 'goods' },
      ]);
      await tx.execute(
        sql`UPDATE app.sales_orders SET status = 'draft', number = NULL, seq = NULL, fiscal_year = NULL,
              confirmed_at = NULL WHERE id = ${one.salesOrderId}`,
      );
      return one;
    });
    current.grants = PREPARE_ONLY;
    expect(await failure(service.plan({ salesOrderId: draftOrder.salesOrderId }))).toMatchObject({
      status: 409,
      code: 'invalid_transition',
      message: 'Only a confirmed sales order can be delivered.',
    });
    current.grants = READ_PREPARE;
  });
});

describe('lists, filters and plans', () => {
  it('lists, filters and plans', async () => {
    const order = await run((tx) =>
      insertConfirmedSalesOrder(tx, scopeA, seed(), [{ quantity: '10', supplyKind: 'goods' }]),
    );
    await run((tx) =>
      ledger.postIn(
        tx,
        scopeA,
        userActor(),
        { sourceType: 'receipt', sourceId: randomUUID(), occurredOn: '2026-12-12' },
        [
          {
            sourceLineId: randomUUID(),
            movementType: 'receipt',
            itemId: cab,
            place: { warehouseId, locationId: mainId, batchId: null },
            quantity: '5',
            valueNpr: '500.00',
          },
        ],
      ),
    );
    const lineId = order.lineIds[0]!;
    const make = (quantity: string) =>
      service.create(
        {
          salesOrderId: order.salesOrderId,
          warehouseId,
          lines: [{ salesOrderLineId: lineId, itemId: cab, quantity }],
        },
        randomUUID(),
      );
    const draft = await make('1');
    const reserved = await make('1');
    const cancelled = await make('1');
    await service.reserve(
      reserved.id,
      { lines: [{ lineId: reserved.lines[0]!.id, locationId: mainId }], expectedVersion: 1 },
      randomUUID(),
    );
    await service.cancel(
      cancelled.id,
      { reason: 'No longer needed', expectedVersion: 1 },
      randomUUID(),
    );

    const draftOnly = await service.list(
      ListDeliveryOrdersQuerySchema.parse({
        salesOrderId: order.salesOrderId,
        status: ['draft'],
        limit: 50,
        offset: 0,
      }),
    );
    expect(draftOnly.total).toBe(1);
    expect(draftOnly.rows[0]?.id).toBe(draft.id);

    const found = await service.list(
      ListDeliveryOrdersQuerySchema.parse({ q: order.number, limit: 50, offset: 0 }),
    );
    expect(found.total).toBe(3);

    const page = await service.list(
      ListDeliveryOrdersQuerySchema.parse({ q: order.number, limit: 1, offset: 1 }),
    );
    expect(page.rows).toHaveLength(1);
    expect(page.total).toBe(3);
    expect(page.rows[0]?.lineCount).toBe(1);

    const plan = await service.plan({ salesOrderNumber: order.number.toLowerCase() });
    expect(plan.salesOrderId).toBe(order.salesOrderId);
    expect(plan.salesOrderStatus).toBe('confirmed');
    expect(plan.lines[0]?.remainingQuantity).toBe('8.0000');

    // 10 ordered with 6 reserved leaves 4 available on the plan and for a subsequent delivery order.
    const tenOrder = await run((tx) =>
      insertConfirmedSalesOrder(tx, scopeA, seed(), [{ quantity: '10', supplyKind: 'goods' }]),
    );
    await run((tx) =>
      ledger.postIn(
        tx,
        scopeA,
        userActor(),
        { sourceType: 'receipt', sourceId: randomUUID(), occurredOn: '2026-12-12' },
        [
          {
            sourceLineId: randomUUID(),
            movementType: 'receipt',
            itemId: cab,
            place: { warehouseId, locationId: mainId, batchId: null },
            quantity: '6',
            valueNpr: '600.00',
          },
        ],
      ),
    );
    const threeReserved = await service.create(
      {
        salesOrderId: tenOrder.salesOrderId,
        warehouseId,
        lines: [{ salesOrderLineId: tenOrder.lineIds[0]!, itemId: cab, quantity: '3' }],
      },
      randomUUID(),
    );
    await service.reserve(
      threeReserved.id,
      { lines: [{ lineId: threeReserved.lines[0]!.id, locationId: mainId }], expectedVersion: 1 },
      randomUUID(),
    );
    const threeDraft = await service.create(
      {
        salesOrderId: tenOrder.salesOrderId,
        warehouseId,
        lines: [{ salesOrderLineId: tenOrder.lineIds[0]!, itemId: cab, quantity: '3' }],
      },
      randomUUID(),
    );
    expect(threeDraft.status).toBe('draft');
    const tenPlan = await service.plan({ salesOrderId: tenOrder.salesOrderId });
    expect(tenPlan.lines[0]).toMatchObject({
      orderedQuantity: '10.0000',
      plannedQuantity: '6.0000',
      dispatchedQuantity: '0.0000',
      remainingQuantity: '4.0000',
    });
    expect(
      await failure(
        service.create(
          {
            salesOrderId: tenOrder.salesOrderId,
            warehouseId,
            lines: [{ salesOrderLineId: tenOrder.lineIds[0]!, itemId: cab, quantity: '5' }],
          },
          randomUUID(),
        ),
      ),
    ).toMatchObject({ status: 422, code: 'over_delivery' });
    const fourRemaining = await service.create(
      {
        salesOrderId: tenOrder.salesOrderId,
        warehouseId,
        lines: [{ salesOrderLineId: tenOrder.lineIds[0]!, itemId: cab, quantity: '4' }],
      },
      randomUUID(),
    );
    expect(fourRemaining.lines[0]?.quantity).toBe('4.0000');

    current.grants = READ_PREPARE;
    const hidden = await service.get(draft.id);
    expect(hidden.lines[0]).not.toHaveProperty('costNpr');
    current.grants = WITH_COST;
    const shown = await service.get(draft.id);
    expect(shown.lines[0]).toHaveProperty('costNpr', null);
    current.grants = READ_PREPARE;
  });
});

describe('edits a draft only, with the current version', () => {
  it('edits a draft only, with the current version', async () => {
    const order = await run((tx) =>
      insertConfirmedSalesOrder(tx, scopeA, seed(), [{ quantity: '10', supplyKind: 'goods' }]),
    );
    await run((tx) =>
      ledger.postIn(
        tx,
        scopeA,
        userActor(),
        { sourceType: 'receipt', sourceId: randomUUID(), occurredOn: '2026-12-12' },
        [
          {
            sourceLineId: randomUUID(),
            movementType: 'receipt',
            itemId: cab,
            place: { warehouseId, locationId: mainId, batchId: null },
            quantity: '10',
            valueNpr: '1000.00',
          },
        ],
      ),
    );
    const lineId = order.lineIds[0]!;
    const make = (quantity: string) =>
      service.create(
        {
          salesOrderId: order.salesOrderId,
          warehouseId,
          lines: [{ salesOrderLineId: lineId, itemId: cab, quantity }],
        },
        randomUUID(),
      );
    const a = await make('9');
    await make('1');

    const edited = await service.update(
      a.id,
      { lines: [{ salesOrderLineId: lineId, itemId: cab, quantity: '9' }], expectedVersion: 1 },
      randomUUID(),
    );
    expect(edited.version).toBe(2);
    expect(
      await failure(
        service.update(
          a.id,
          {
            lines: [{ salesOrderLineId: lineId, itemId: cab, quantity: '10' }],
            expectedVersion: 2,
          },
          randomUUID(),
        ),
      ),
    ).toMatchObject({ status: 422, code: 'over_delivery' });
    expect(
      await failure(
        service.update(a.id, { plannedOn: '2026-12-20', expectedVersion: 1 }, randomUUID()),
      ),
    ).toMatchObject({ status: 409, code: 'conflict' });

    const reserved = await service.reserve(
      a.id,
      { lines: [{ lineId: edited.lines[0]!.id, locationId: mainId }], expectedVersion: 2 },
      randomUUID(),
    );
    expect(reserved.number).toMatch(/^DO-/);
    expect(
      await failure(
        service.update(a.id, { plannedOn: '2026-12-21', expectedVersion: 3 }, randomUUID()),
      ),
    ).toMatchObject({ status: 409, code: 'invalid_transition' });

    const numbers = await run((tx) =>
      sourceNumbers(tx, scopeA, [
        { sourceType: 'delivery_order', sourceId: a.id },
        { sourceType: 'delivery_order', sourceId: randomUUID() },
      ]),
    );
    expect(numbers.get(`delivery_order:${a.id}`)).toBe(reserved.number);
    expect(numbers.size).toBe(1);
  });
});
