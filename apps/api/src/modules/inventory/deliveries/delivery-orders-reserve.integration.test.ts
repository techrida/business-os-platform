// Integration test of delivery order reservation and serial allocation (P7 unit S28) on a real Postgres: the
// ledger sets stock and serials aside and numbers the order; a serial unit belongs to one order only; release and
// cancel give the stock back; two orders race for the last unit. Real: migrations, the app pool, the service,
// StockLedgerService with the serial register, NumberingService and AuditService. Faked: the caller.
// Run: pnpm --filter @bos/api exec vitest run src/modules/inventory/deliveries/delivery-orders-reserve.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import { HttpException } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import type { Principal } from '../../../platform/authz/principal';
import type { DbTransaction, TxScope } from '../../../platform/db/tx';
import { SerialsReadService } from '../stock/serials/serials-read.service';
import type { StockPlace } from '../stock/stock-ledger.types';
import { failure } from '../test/harness';
import { createDeliveryHarness, type DeliveryHarness } from './test/harness';
import {
  insertConfirmedSalesOrder,
  insertDeliveryOrderLine,
} from './testing/delivery-order-fixture';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const READ_PREPARE: Principal['grants'] = new Map([
  ['inventory.stock.read', 'all'],
  ['inventory.delivery.prepare', 'all'],
]);

let h: DeliveryHarness;
let ownerPool: DeliveryHarness['ownerPool'];
let f: DeliveryHarness['f'];
let scopeA: TxScope;
let service: DeliveryHarness['orders'];
let ledger: DeliveryHarness['ledger'];
let serials: SerialsReadService;
let warehouseId = '';
let otherWarehouseId = '';
let otherLocationId = '';
let mainId = '';
let shelfId = '';
let quarantineId = '';
let cab = '';
let lap = '';
let cem = '';

const run = <T>(fn: (tx: DbTransaction) => Promise<T>, scope?: TxScope): Promise<T> =>
  h.run(fn, scope);
const newItem: DeliveryHarness['newItem'] = (input) => h.newItem(input);
const seed = () => h.seed();
const today = '2026-12-12';
const main = (): StockPlace => h.mainPlace;

async function receive(
  itemId: string,
  quantity: string,
  valueNpr: string,
  place: StockPlace = main(),
  newSerials?: { serialNo: string; costNpr: string }[],
): Promise<Map<string, string>> {
  return h.receive({ itemId, quantity, valueNpr, place, occurredOn: today, newSerials });
}

async function balance(
  itemId: string,
  locationId: string,
): Promise<{ quantity: string; reserved: string }> {
  const result = await run((tx) =>
    tx.execute<{ quantity: string; reserved: string }>(
      sql`SELECT quantity, reserved FROM app.stock_balances
           WHERE tenant_id = ${scopeA.tenantId} AND organization_id = ${scopeA.organizationId}
             AND item_id = ${itemId} AND location_id = ${locationId} AND batch_id IS NULL`,
    ),
  );
  const row = result.rows[0];
  return { quantity: row?.quantity ?? '0', reserved: row?.reserved ?? '0' };
}

/** A second line on the same delivery order, for the "every line exactly once" cases. */
async function insertSecondLine(input: {
  deliveryOrderId: string;
  salesOrderId: string;
  salesOrderLineId: string;
  itemId: string;
  quantity?: string;
}): Promise<string> {
  return h.insertId(
    sql`INSERT INTO app.delivery_order_lines (tenant_id, organization_id, delivery_order_id, sales_order_id,
          line_no, sales_order_line_id, item_id, quantity)
        VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, ${input.deliveryOrderId}, ${input.salesOrderId},
          2, ${input.salesOrderLineId}, ${input.itemId}, ${input.quantity ?? '1'}) RETURNING id`,
  );
}

/** A confirmed order line and a draft delivery order of `quantity` for it. */
async function draftOrder(
  quantity: string,
  itemId: string,
  orderedQuantity = '10',
): Promise<{ salesOrderId: string; deliveryOrderId: string; lineId: string }> {
  const order = await h.seedConfirmedOrder([{ quantity: orderedQuantity, supplyKind: 'goods' }]);
  const created = await service.create(
    {
      salesOrderId: order.salesOrderId,
      warehouseId,
      lines: [{ salesOrderLineId: order.lineIds[0]!, itemId, quantity }],
    },
    randomUUID(),
  );
  return {
    salesOrderId: order.salesOrderId,
    deliveryOrderId: created.id,
    lineId: created.lines[0]!.id,
  };
}

beforeAll(async () => {
  h = await createDeliveryHarness({ grants: READ_PREPARE });
  ({ ownerPool, f, scopeA, orders: service, ledger, warehouseId, mainId } = h);
  const location = (code: string, kind: 'storage' | 'quarantine'): Promise<string> =>
    h.insertId(
      sql`INSERT INTO app.warehouse_locations (tenant_id, organization_id, warehouse_id, code, name, kind)
          VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, ${warehouseId}, ${code}, ${code}, ${kind}) RETURNING id`,
    );
  shelfId = await location('SHELF', 'storage');
  quarantineId = await location('QUARANTINE', 'quarantine');
  otherWarehouseId = await h.insertId(
    sql`INSERT INTO app.warehouses (tenant_id, organization_id, code, name, is_default)
        VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, 'W2', 'W2', false) RETURNING id`,
  );
  otherLocationId = await h.insertId(
    sql`INSERT INTO app.warehouse_locations (tenant_id, organization_id, warehouse_id, code, name, kind)
        VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, ${otherWarehouseId}, 'SECOND', 'SECOND', 'storage') RETURNING id`,
  );
  cab = await h.newItem({ code: 'CAB', warrantyMonths: 12 });
  lap = await h.newItem({ code: 'LAP', tracking: 'serial' });
  cem = await h.newItem({ code: 'CEM', tracking: 'batch' });
  serials = new SerialsReadService(h.db, h.caller);
});

afterAll(async () => {
  if (h) await h.close();
});

describe('reserving sets stock aside and numbers the delivery order', () => {
  it('reserving sets stock aside and numbers the delivery order', async () => {
    await receive(cab, '5', '500.00');
    const first = await draftOrder('3', cab);
    const reserved = await service.reserve(
      first.deliveryOrderId,
      { lines: [{ lineId: first.lineId, locationId: mainId }], expectedVersion: 1 },
      randomUUID(),
    );
    expect(reserved.status).toBe('reserved');
    expect(reserved.number).toMatch(/^DO-/);
    expect(reserved.lines[0]?.locationId).toBe(mainId);
    expect(await balance(cab, mainId)).toMatchObject({ quantity: '5.0000', reserved: '3.0000' });

    const second = await draftOrder('3', cab);
    expect(
      await failure(
        service.reserve(
          second.deliveryOrderId,
          { lines: [{ lineId: second.lineId, locationId: mainId }], expectedVersion: 1 },
          randomUUID(),
        ),
      ),
    ).toMatchObject({ status: 409, code: 'stock_insufficient' });

    const elsewhere = await draftOrder('1', cab);
    expect(
      await failure(
        service.reserve(
          elsewhere.deliveryOrderId,
          {
            lines: [{ lineId: elsewhere.lineId, locationId: otherLocationId }],
            expectedVersion: 1,
          },
          randomUUID(),
        ),
      ),
    ).toMatchObject({ status: 404, message: 'Location not found' });
    expect(
      await failure(
        service.reserve(
          elsewhere.deliveryOrderId,
          { lines: [{ lineId: elsewhere.lineId, locationId: quarantineId }], expectedVersion: 1 },
          randomUUID(),
        ),
      ),
    ).toMatchObject({
      status: 422,
      message: 'Stock can be set aside only from a storage location.',
    });

    // Every line exactly once, case-insensitive ids, with no side effects.
    const twoLineOrder = await run((tx) =>
      insertConfirmedSalesOrder(tx, scopeA, seed(), [
        { quantity: '10', supplyKind: 'goods' },
        { quantity: '10', supplyKind: 'goods' },
      ]),
    );
    const twoLines = await run((tx) =>
      insertDeliveryOrderLine(tx, scopeA, {
        salesOrderId: twoLineOrder.salesOrderId,
        itemId: cab,
        warehouseId,
        createdBy: f.ownerUserId,
        quantity: '1',
      }),
    );
    const secondLine = await insertSecondLine({
      deliveryOrderId: twoLines.deliveryOrderId,
      salesOrderId: twoLineOrder.salesOrderId,
      salesOrderLineId: twoLineOrder.lineIds[1]!,
      itemId: cab,
      quantity: '1',
    });
    expect(
      await failure(
        service.reserve(
          twoLines.deliveryOrderId,
          {
            lines: [{ lineId: twoLines.deliveryOrderLineId, locationId: mainId }],
            expectedVersion: 1,
          },
          randomUUID(),
        ),
      ),
    ).toMatchObject({ status: 422, message: 'Choose a location for every line.' });
    expect(
      await failure(
        service.reserve(
          twoLines.deliveryOrderId,
          {
            lines: [
              { lineId: twoLines.deliveryOrderLineId, locationId: mainId },
              { lineId: twoLines.deliveryOrderLineId.toUpperCase(), locationId: mainId },
              { lineId: secondLine, locationId: mainId },
            ],
            expectedVersion: 1,
          },
          randomUUID(),
        ),
      ),
    ).toMatchObject({ status: 422, message: 'Choose a location for every line.' });
    const stillDraft = await run((tx) =>
      tx.execute<{ status: string; number: string | null; version: number }>(
        sql`SELECT status, number, version FROM app.delivery_orders WHERE id = ${twoLines.deliveryOrderId}`,
      ),
    );
    expect(stillDraft.rows[0]).toEqual({ status: 'draft', number: null, version: 1 });
  });
});

describe('a serial unit can be set aside for one delivery order only', () => {
  it('a serial unit can be set aside for one delivery order only', async () => {
    const units = await receive(lap, '2', '200.00', main(), [
      { serialNo: 'SN-1', costNpr: '100.00' },
      { serialNo: 'SN-2', costNpr: '100.00' },
    ]);
    const sn1 = units.get('SN-1')!;
    const sn2 = units.get('SN-2')!;

    const a = await draftOrder('1', lap);
    const reserved = await service.reserve(
      a.deliveryOrderId,
      { lines: [{ lineId: a.lineId, locationId: mainId, serialIds: [sn1] }], expectedVersion: 1 },
      randomUUID(),
    );
    expect(
      await run((tx) =>
        tx.execute<{ status: string }>(sql`SELECT status FROM app.stock_serials WHERE id = ${sn1}`),
      ),
    ).toMatchObject({ rows: [{ status: 'reserved' }] });
    expect(
      await run((tx) =>
        tx.execute<{ n: number }>(
          sql`SELECT count(*)::int AS n FROM app.delivery_order_serials WHERE delivery_order_line_id = ${a.lineId}`,
        ),
      ),
    ).toMatchObject({ rows: [{ n: 1 }] });

    const b = await draftOrder('1', lap);
    expect(
      await failure(
        service.reserve(
          b.deliveryOrderId,
          {
            lines: [{ lineId: b.lineId, locationId: mainId, serialIds: [sn1] }],
            expectedVersion: 1,
          },
          randomUUID(),
        ),
      ),
    ).toMatchObject({ status: 409, code: 'serial_not_available' });
    expect(
      await failure(
        service.reserve(
          b.deliveryOrderId,
          { lines: [{ lineId: b.lineId, locationId: mainId }], expectedVersion: 1 },
          randomUUID(),
        ),
      ),
    ).toMatchObject({ status: 422, code: 'serials_required' });

    const view = await serials.get(sn1);
    expect(view.deliveryOrderId).toBe(a.deliveryOrderId);
    expect(view.deliveryOrderNumber).toBe(reserved.number);

    // Duplicate serial UUIDs (within a line or across lines, including case variants) fail with 422 before the ledger.
    const dupOrder = await run((tx) =>
      insertConfirmedSalesOrder(tx, scopeA, seed(), [
        { quantity: '1', supplyKind: 'goods' },
        { quantity: '1', supplyKind: 'goods' },
      ]),
    );
    const dupDraft = await service.create(
      {
        salesOrderId: dupOrder.salesOrderId,
        warehouseId,
        lines: [
          { salesOrderLineId: dupOrder.lineIds[0]!, itemId: lap, quantity: '1' },
          { salesOrderLineId: dupOrder.lineIds[1]!, itemId: lap, quantity: '1' },
        ],
      },
      randomUUID(),
    );
    expect(
      await failure(
        service.reserve(
          dupDraft.id,
          {
            lines: [
              { lineId: dupDraft.lines[0]!.id, locationId: mainId, serialIds: [sn2.toLowerCase()] },
              { lineId: dupDraft.lines[1]!.id, locationId: mainId, serialIds: [sn2.toUpperCase()] },
            ],
            expectedVersion: 1,
          },
          randomUUID(),
        ),
      ),
    ).toMatchObject({
      status: 422,
      code: 'unprocessable',
      message: 'Each serial number can appear once.',
    });
    const dupDraftState = await run((tx) =>
      tx.execute<{ status: string; number: string | null; version: number }>(
        sql`SELECT status, number, version FROM app.delivery_orders WHERE id = ${dupDraft.id}`,
      ),
    );
    expect(dupDraftState.rows[0]).toEqual({ status: 'draft', number: null, version: 1 });
    expect(
      await run((tx) =>
        tx.execute<{ n: number }>(
          sql`SELECT count(*)::int AS n FROM app.stock_reservations WHERE source_id = ${dupDraft.id}`,
        ),
      ),
    ).toMatchObject({ rows: [{ n: 0 }] });

    // The same printed serial number is valid on different catalogue items; uniqueness is item-scoped.
    const sharedLap = await receive(lap, '1', '100.00', main(), [
      { serialNo: 'SHARED-1', costNpr: '100.00' },
    ]);
    const cabSerial = await newItem({ code: 'CAB-SERIAL', tracking: 'serial' });
    const sharedCab = await receive(cabSerial, '1', '100.00', main(), [
      { serialNo: 'SHARED-1', costNpr: '100.00' },
    ]);
    const sharedOrder = await run((tx) =>
      insertConfirmedSalesOrder(tx, scopeA, seed(), [
        { quantity: '1', supplyKind: 'goods' },
        { quantity: '1', supplyKind: 'goods' },
      ]),
    );
    const sharedDraft = await service.create(
      {
        salesOrderId: sharedOrder.salesOrderId,
        warehouseId,
        lines: [
          { salesOrderLineId: sharedOrder.lineIds[0]!, itemId: lap, quantity: '1' },
          { salesOrderLineId: sharedOrder.lineIds[1]!, itemId: cabSerial, quantity: '1' },
        ],
      },
      randomUUID(),
    );
    const sharedReserved = await service.reserve(
      sharedDraft.id,
      {
        lines: [
          {
            lineId: sharedDraft.lines[0]!.id,
            locationId: mainId,
            serialIds: [sharedLap.get('SHARED-1')!],
          },
          {
            lineId: sharedDraft.lines[1]!.id,
            locationId: mainId,
            serialIds: [sharedCab.get('SHARED-1')!],
          },
        ],
        expectedVersion: 1,
      },
      randomUUID(),
    );
    expect(
      sharedReserved.lines.map((line) => line.serials.map((serial) => serial.serialNo)),
    ).toEqual([['SHARED-1'], ['SHARED-1']]);

    // Two orders race for SN-2 while another physical unit is free: one wins, the loser changes nothing.
    const d = await draftOrder('1', lap);
    const e = await draftOrder('1', lap);
    const reserveOne = (order: { deliveryOrderId: string; lineId: string }) =>
      service.reserve(
        order.deliveryOrderId,
        {
          lines: [{ lineId: order.lineId, locationId: mainId, serialIds: [sn2] }],
          expectedVersion: 1,
        },
        randomUUID(),
      );
    const settled = await Promise.allSettled([reserveOne(d), reserveOne(e)]);
    expect(settled.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const loser = settled[0].status === 'rejected' ? d : e;
    const loserState = await run((tx) =>
      tx.execute<{ status: string; number: string | null; version: number }>(
        sql`SELECT status, number, version FROM app.delivery_orders WHERE id = ${loser.deliveryOrderId}`,
      ),
    );
    expect(loserState.rows[0]).toEqual({ status: 'draft', number: null, version: 1 });
    expect(
      await run((tx) =>
        tx.execute<{ n: number }>(
          sql`SELECT count(*)::int AS n FROM app.delivery_order_serials WHERE delivery_order_line_id = ${loser.lineId}`,
        ),
      ),
    ).toMatchObject({ rows: [{ n: 0 }] });
    expect(
      await run((tx) =>
        tx.execute<{ n: number }>(
          sql`SELECT count(*)::int AS n FROM app.stock_reservations WHERE source_id = ${loser.deliveryOrderId}`,
        ),
      ),
    ).toMatchObject({ rows: [{ n: 0 }] });
    expect(
      await run((tx) =>
        tx.execute<{ n: number }>(
          sql`SELECT count(*)::int AS n FROM app.stock_serial_events
               WHERE serial_id = ${sn2} AND document_id = ${loser.deliveryOrderId}`,
        ),
      ),
    ).toMatchObject({ rows: [{ n: 0 }] });

    const batch = await run((tx) =>
      ledger.ensureBatch(tx, scopeA, cem, {
        batchNo: 'B-1',
        expiryOn: null,
        manufacturedOn: null,
        vendorId: null,
      }),
    );
    await receive(cem, '1', '50.00', { warehouseId, locationId: mainId, batchId: batch });
    const batchOrder = await draftOrder('1', cem);
    expect(
      await failure(
        service.reserve(
          batchOrder.deliveryOrderId,
          { lines: [{ lineId: batchOrder.lineId, locationId: mainId }], expectedVersion: 1 },
          randomUUID(),
        ),
      ),
    ).toMatchObject({ status: 422, code: 'batch_required' });
  });
});

describe('release and cancel give the stock back', () => {
  it('release and cancel give the stock back', async () => {
    const item = await newItem({ code: 'CAB' });
    await receive(item, '5', '500.00');
    const order = await draftOrder('2', item);
    const reserved = await service.reserve(
      order.deliveryOrderId,
      { lines: [{ lineId: order.lineId, locationId: mainId }], expectedVersion: 1 },
      randomUUID(),
    );
    const released = await service.release(
      order.deliveryOrderId,
      { expectedVersion: 2 },
      randomUUID(),
    );
    expect(released).toMatchObject({ status: 'draft', number: reserved.number });
    expect(released.lines[0]?.locationId).toBeNull();
    expect((await balance(item, mainId)).reserved).toBe('0.0000');

    const again = await service.reserve(
      order.deliveryOrderId,
      { lines: [{ lineId: order.lineId, locationId: mainId }], expectedVersion: 3 },
      randomUUID(),
    );
    expect(again.number).toBe(reserved.number);

    // The number and the planned quantity stay through a release; a cancel frees the planning capacity.
    const planAfterRelease = await service.plan({ salesOrderId: order.salesOrderId });
    expect(planAfterRelease.lines[0]?.plannedQuantity).toBe('2.0000');
    await service.release(order.deliveryOrderId, { expectedVersion: 4 }, randomUUID());
    const cancelled = await service.cancel(
      order.deliveryOrderId,
      { reason: 'Customer moved the date', expectedVersion: 5 },
      randomUUID(),
    );
    expect(cancelled.status).toBe('cancelled');
    const planAfterCancel = await service.plan({ salesOrderId: order.salesOrderId });
    expect(planAfterCancel.lines[0]?.plannedQuantity).toBe('0.0000');
    expect(
      await failure(
        service.cancel(
          order.deliveryOrderId,
          { reason: 'Again', expectedVersion: 6 },
          randomUUID(),
        ),
      ),
    ).toMatchObject({ status: 409, code: 'invalid_transition' });

    // A serial unit goes back on release, and freeing one order leaves another order's unit reserved.
    const units = await receive(lap, '2', '200.00', main(), [
      { serialNo: 'SN-R1', costNpr: '100.00' },
      { serialNo: 'SN-R2', costNpr: '100.00' },
    ]);
    const ra = await draftOrder('1', lap);
    const rb = await draftOrder('1', lap);
    await service.reserve(
      ra.deliveryOrderId,
      {
        lines: [{ lineId: ra.lineId, locationId: mainId, serialIds: [units.get('SN-R1')!] }],
        expectedVersion: 1,
      },
      randomUUID(),
    );
    await service.reserve(
      rb.deliveryOrderId,
      {
        lines: [{ lineId: rb.lineId, locationId: mainId, serialIds: [units.get('SN-R2')!] }],
        expectedVersion: 1,
      },
      randomUUID(),
    );
    await service.release(ra.deliveryOrderId, { expectedVersion: 2 }, randomUUID());
    const r2 = await run((tx) =>
      tx.execute<{ status: string }>(
        sql`SELECT status FROM app.stock_serials WHERE id = ${units.get('SN-R2')!}`,
      ),
    );
    expect(r2.rows[0]).toEqual({ status: 'reserved' });
    const cancelledSerial = await service.cancel(
      rb.deliveryOrderId,
      { reason: 'Customer moved the date', expectedVersion: 2 },
      randomUUID(),
    );
    expect(cancelledSerial.status).toBe('cancelled');
    const freed = await run((tx) =>
      tx.execute<{ status: string }>(
        sql`SELECT status FROM app.stock_serials WHERE id = ${units.get('SN-R2')!}`,
      ),
    );
    expect(freed.rows[0]).toEqual({ status: 'in_stock' });
    expect(
      await run((tx) =>
        tx.execute<{ n: number }>(
          sql`SELECT count(*)::int AS n FROM app.delivery_order_serials WHERE delivery_order_line_id = ${rb.lineId}`,
        ),
      ),
    ).toMatchObject({ rows: [{ n: 0 }] });

    // Two commands on the same version: one wins, the other sees the moved row.
    const raceItem = await newItem({ code: 'CAB' });
    await receive(raceItem, '1', '100.00');
    const raceOrder = await draftOrder('1', raceItem);
    await service.reserve(
      raceOrder.deliveryOrderId,
      { lines: [{ lineId: raceOrder.lineId, locationId: mainId }], expectedVersion: 1 },
      randomUUID(),
    );
    const settled = await Promise.allSettled([
      service.release(raceOrder.deliveryOrderId, { expectedVersion: 2 }, randomUUID()),
      service.cancel(raceOrder.deliveryOrderId, { reason: 'No', expectedVersion: 2 }, randomUUID()),
    ]);
    expect(settled.filter((r) => r.status === 'fulfilled')).toHaveLength(1);

    const actions = await ownerPool.query<{ action: string }>(
      "SELECT action FROM audit.audit_events WHERE entity_id = $1 AND action LIKE 'inventory.delivery.%' ORDER BY occurred_at, action",
      [order.deliveryOrderId],
    );
    expect(actions.rows.map((r) => r.action)).toEqual([
      'inventory.delivery.created',
      'inventory.delivery.reserved',
      'inventory.delivery.released',
      'inventory.delivery.reserved',
      'inventory.delivery.released',
      'inventory.delivery.cancelled',
    ]);
  });
});

describe('two delivery orders race for the last unit', () => {
  it('two delivery orders race for the last unit', async () => {
    await receive(cab, '1', '100.00', { warehouseId, locationId: shelfId, batchId: null });
    const a = await draftOrder('1', cab);
    const b = await draftOrder('1', cab);
    const reserveOne = (order: { deliveryOrderId: string; lineId: string }) =>
      service.reserve(
        order.deliveryOrderId,
        { lines: [{ lineId: order.lineId, locationId: shelfId }], expectedVersion: 1 },
        randomUUID(),
      );
    const settled = await Promise.allSettled([reserveOne(a), reserveOne(b)]);
    expect(settled.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const lost = settled.find((r) => r.status === 'rejected');
    expect(
      lost && lost.status === 'rejected'
        ? ((lost.reason as HttpException).getResponse() as { code?: string })
        : {},
    ).toMatchObject({ code: 'stock_insufficient' });
    expect((await balance(cab, shelfId)).reserved).toBe('1.0000');
  });
});
