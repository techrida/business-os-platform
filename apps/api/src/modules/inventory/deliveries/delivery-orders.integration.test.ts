// Integration test of the delivery order documents (P7 unit S28) on a real Postgres: create from a confirmed
// order (address, project, warranty, idempotency, refusals), the undelivered quantity, entity scoping, the list
// and plan, and an edit with the current version. Real: migrations, the app pool, the service, StockLedgerService,
// NumberingService and AuditService. Faked: the caller (no HTTP request).
// Run: pnpm --filter @bos/api exec vitest run src/modules/inventory/deliveries/delivery-orders.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import { ListDeliveryOrdersQuerySchema } from '@bos/contracts';
import { HttpException } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import type { DbTransaction, TxScope } from '../../../platform/db/tx';
import { sourceNumbers } from '../stock/source-numbers';
import { failure } from '../test/harness';
import { createDeliveryHarness, type DeliveryHarness, type MutableGrants } from './test/harness';
import {
  insertConfirmedSalesOrder,
  insertDeliveryOrderLine,
} from './testing/delivery-order-fixture';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const READ_PREPARE: MutableGrants = new Map([
  ['inventory.stock.read', 'all'],
  ['inventory.delivery.prepare', 'all'],
]);
const PREPARE_ONLY: MutableGrants = new Map([['inventory.delivery.prepare', 'all']]);
const WITH_COST: MutableGrants = new Map([
  ['inventory.stock.read', 'all'],
  ['inventory.delivery.prepare', 'all'],
  ['inventory.cost.read', 'all'],
]);

let h: DeliveryHarness;
let f: DeliveryHarness['f'];
let scopeA: TxScope;
let scopeB: TxScope;
let current: DeliveryHarness['current'];
let service: DeliveryHarness['orders'];
let warehouseId = '';
let mainId = '';
let otherWarehouseId = '';
let cab = '';
let lap = '';
let svc = '';
let lotItem = '';

const run = <T>(fn: (tx: DbTransaction) => Promise<T>, scope?: TxScope): Promise<T> =>
  h.run(fn, scope);
const insertId = (scope: TxScope, query: ReturnType<typeof sql>): Promise<string> =>
  h.insertId(query, scope);
const seed = () => h.seed();
const seedOrderWithCabStock = async (orderedQty: string, receiveQty: string, valueNpr: string) => {
  const order = await h.seedConfirmedOrder([{ quantity: orderedQty, supplyKind: 'goods' }]);
  await h.receive({ itemId: cab, quantity: receiveQty, valueNpr, occurredOn: '2026-12-12' });
  return order;
};

async function auditActions(entityId: string): Promise<string[]> {
  const { rows } = await h.ownerPool.query<{ action: string }>(
    "SELECT action FROM audit.audit_events WHERE entity_id = $1 AND action LIKE 'inventory.delivery.%' ORDER BY occurred_at, action",
    [entityId],
  );
  return rows.map((r) => r.action);
}

beforeAll(async () => {
  h = await createDeliveryHarness({ grants: READ_PREPARE });
  ({ f, scopeA, scopeB, current, orders: service, warehouseId, mainId } = h);
  otherWarehouseId = await h.insertId(
    sql`INSERT INTO app.warehouses (tenant_id, organization_id, code, name, is_default)
        VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, 'W2', 'W2', false) RETURNING id`,
  );
  await h.insertId(
    sql`INSERT INTO app.warehouse_locations (tenant_id, organization_id, warehouse_id, code, name, kind)
        VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, ${otherWarehouseId}, 'SECOND', 'SECOND', 'storage') RETURNING id`,
  );
  cab = await h.newItem({ code: 'CAB', warrantyMonths: 12 });
  lap = await h.newItem({ code: 'LAP', tracking: 'serial' });
  svc = await h.newItem({ code: 'SVC', itemType: 'service' });
  const lotUnitId = await h.insertId(
    sql`SELECT id FROM app.sales_units WHERE tenant_id = ${scopeA.tenantId} AND code = 'lot'`,
  );
  lotItem = await h.newItem({ code: 'LOT', name: 'Lot item', unitId: lotUnitId });
});

afterAll(async () => {
  if (h) await h.close();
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
    const order = await seedOrderWithCabStock('10', '5', '500.00');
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
    const tenOrder = await seedOrderWithCabStock('10', '6', '600.00');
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
    const order = await seedOrderWithCabStock('10', '10', '1000.00');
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
