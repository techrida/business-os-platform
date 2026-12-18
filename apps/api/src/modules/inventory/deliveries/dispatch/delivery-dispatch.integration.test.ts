import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import type { DeliveryGateStatus } from '@bos/contracts';
import { ConflictException } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../../../platform/audit/audit.service';
import type { TxScope } from '../../../../platform/db/tx';
import { EventsService } from '../../../../platform/events/events.service';
import { LedgerService } from '../../../ledger/ledger.service';
import { kathmanduDay } from '../../../quotations/reference/reference.types';
import { DeliveryGate } from '../../../sales-orders/delivery-gate';
import type { StockPlace } from '../../stock/stock-ledger.types';
import { createRecordingPostingPort } from '../../test/harness';
import { createDeliveryHarness, type DeliveryHarness } from '../test/harness';
import { DeliveryDispatchService } from './delivery-dispatch.service';
import { warrantyEnd } from './hold-state';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let h: DeliveryHarness;
let ownerPool: DeliveryHarness['ownerPool'];
let db: DeliveryHarness['db'];
let f: DeliveryHarness['f'];
let scopeA: TxScope;
let caller: DeliveryHarness['caller'];
let grants: DeliveryHarness['current']['grants'];
let ledger: DeliveryHarness['ledger'];
let deliveryOrdersService: DeliveryHarness['orders'];
let realGate: DeliveryGate;
let unitId = '';
let categoryId = '';
let laptopCategoryId = '';
let warehouseId = '';
let mainId = '';
let cab = '';
let lap = '';

const insertId = (query: ReturnType<typeof sql>): Promise<string> => h.insertId(query);
const today = () => h.today();

async function receive(
  itemId: string,
  quantity: string,
  valueNpr: string,
  place?: StockPlace,
  serials?: { serialNo: string; costNpr: string }[],
) {
  return h.receive({ itemId, quantity, valueNpr, place, newSerials: serials });
}

async function schedule(salesOrderId: string, advance: boolean): Promise<void> {
  const order = await ownerPool.query<{ amount_npr: string }>(
    'SELECT amount_npr FROM app.sales_orders WHERE id = $1',
    [salesOrderId],
  );
  const total = Number(order.rows[0]?.amount_npr ?? '0');
  const half = (total / 2).toFixed(2);
  await h.addDeliverySchedule(
    salesOrderId,
    advance
      ? [
          { seq: 1, trigger: 'advance', percent: '50.0000', amount: half, status: 'billable' },
          { seq: 2, trigger: 'delivery', percent: '50.0000', amount: half, status: 'planned' },
        ]
      : [
          {
            seq: 1,
            trigger: 'delivery',
            percent: '100.0000',
            amount: total.toFixed(2),
            status: 'planned',
          },
        ],
  );
}

const release = (salesOrderId: string) => h.addManualRelease(salesOrderId);

const seedOrder = async (
  lines: { quantity: string; itemId: string; supplyKind?: 'goods' | 'service' }[],
  options: { project?: boolean; serialIdsByItem?: Record<string, string[]> } = {},
) => {
  const order = await h.seedConfirmedOrder(
    lines.map((line) => ({
      quantity: line.quantity,
      supplyKind: line.supplyKind ?? 'goods',
      catalogItemId: line.itemId,
    })),
  );
  const projectId = options.project
    ? await h.createProjectForOrder(order.salesOrderId, 'Dispatch warranty project')
    : null;
  const created = await deliveryOrdersService.create(
    {
      salesOrderId: order.salesOrderId,
      warehouseId,
      lines: lines.map((line, index) => ({
        salesOrderLineId: order.lineIds[index]!,
        itemId: line.itemId,
        quantity: line.quantity,
      })),
    },
    randomUUID(),
  );
  const reserved = await deliveryOrdersService.reserve(
    created.id,
    {
      lines: created.lines.map((line) => ({
        lineId: line.id,
        locationId: mainId,
        ...(line.itemId === lap ? { serialIds: options.serialIdsByItem?.[line.itemId] ?? [] } : {}),
      })),
      expectedVersion: created.version,
    },
    randomUUID(),
  );
  return { order, created, reserved, projectId };
};

const recording = createRecordingPostingPort;

beforeAll(async () => {
  h = await createDeliveryHarness();
  ({
    ownerPool,
    db,
    f,
    scopeA,
    caller,
    ledger,
    orders: deliveryOrdersService,
    unitId,
    categoryId,
    warehouseId,
    mainId,
  } = h);
  grants = h.current.grants;
  laptopCategoryId = await h.insertId(sql`INSERT INTO app.catalog_categories (tenant_id, code, name)
    VALUES (${scopeA.tenantId}, 'SERIAL', 'Serial hardware') RETURNING id`);
  cab = await h.newItem({ code: 'CAB', name: 'Cable', warrantyMonths: 12 });
  lap = await h.newItem({
    code: 'LAP',
    name: 'Laptop',
    tracking: 'serial',
    categoryId: laptopCategoryId,
    warrantyMonths: 12,
  });
  realGate = new DeliveryGate(db, new LedgerService());
});

afterAll(async () => {
  if (h) await h.close();
});

describe('delivery dispatch against the real database', () => {
  it('blocks a held order before stock, posting, or dispatch audit changes', async () => {
    await receive(cab, '2', '200.00');
    const { created, reserved } = await seedOrder([{ quantity: '2', itemId: cab }]);
    await schedule(
      (
        await ownerPool.query<{ sales_order_id: string }>(
          'SELECT sales_order_id FROM app.delivery_orders WHERE id = $1',
          [created.id],
        )
      ).rows[0]!.sales_order_id,
      true,
    );
    const posting = recording();
    const service = new DeliveryDispatchService(
      db,
      caller,
      ledger,
      realGate,
      new AuditService(db),
      new EventsService(),
      posting,
    );
    await expect(
      service.dispatch(
        created.id,
        { dispatchedOn: today(), expectedVersion: reserved.version },
        randomUUID(),
      ),
    ).rejects.toMatchObject({ response: { code: 'delivery_hold' } });
    const row = await deliveryOrdersService.get(created.id);
    expect(row.status).toBe('reserved');
    expect(posting.events).toEqual([]);
    const count = await ownerPool.query<{ count: string }>(
      "SELECT count(*) FROM app.stock_movements WHERE source_type = 'delivery_order' AND source_id = $1",
      [created.id],
    );
    expect(count.rows[0]?.count).toBe('0');
    const actions = await ownerPool.query<{ action: string }>(
      "SELECT action FROM audit.audit_events WHERE entity_id = $1 AND action LIKE 'inventory.delivery.%' ORDER BY occurred_at",
      [created.id],
    );
    expect(actions.rows.map((row) => row.action)).toContain('inventory.delivery.dispatch_blocked');
  });

  it('passes the real manual release and no-advance gate cases, and rechecks a changed hold after reservation', async () => {
    await receive(cab, '3', '300.00');
    const manual = await seedOrder([{ quantity: '1', itemId: cab }]);
    const manualSalesOrderId = (
      await ownerPool.query<{ sales_order_id: string }>(
        'SELECT sales_order_id FROM app.delivery_orders WHERE id = $1',
        [manual.created.id],
      )
    ).rows[0]!.sales_order_id;
    await schedule(manualSalesOrderId, true);
    await release(manualSalesOrderId);
    const manualService = new DeliveryDispatchService(
      db,
      caller,
      ledger,
      realGate,
      new AuditService(db),
      new EventsService(),
      recording(),
    );
    const released = await manualService.dispatch(
      manual.created.id,
      { dispatchedOn: today(), expectedVersion: manual.reserved.version },
      randomUUID(),
    );
    expect(released).toMatchObject({ status: 'dispatched', holdState: 'override' });

    const noAdvance = await seedOrder([{ quantity: '1', itemId: cab }]);
    const noAdvanceSalesOrderId = (
      await ownerPool.query<{ sales_order_id: string }>(
        'SELECT sales_order_id FROM app.delivery_orders WHERE id = $1',
        [noAdvance.created.id],
      )
    ).rows[0]!.sales_order_id;
    await schedule(noAdvanceSalesOrderId, false);
    const noAdvanceService = new DeliveryDispatchService(
      db,
      caller,
      ledger,
      realGate,
      new AuditService(db),
      new EventsService(),
      recording(),
    );
    const dispatched = await noAdvanceService.dispatch(
      noAdvance.created.id,
      { dispatchedOn: today(), expectedVersion: noAdvance.reserved.version },
      randomUUID(),
    );
    expect(dispatched).toMatchObject({ status: 'dispatched', holdState: 'no_advance' });

    const changed = await seedOrder([{ quantity: '1', itemId: cab }]);
    const changedSalesOrderId = (
      await ownerPool.query<{ sales_order_id: string }>(
        'SELECT sales_order_id FROM app.delivery_orders WHERE id = $1',
        [changed.created.id],
      )
    ).rows[0]!.sales_order_id;
    await schedule(changedSalesOrderId, true);
    let holdReturned = false;
    const changingGate = {
      assertReleasable: vi.fn(() => {
        if (holdReturned)
          throw new ConflictException({ code: 'delivery_hold', message: 'hold returned' });
      }),
      status: vi.fn(
        () =>
          (holdReturned
            ? {
                held: true,
                kind: null,
                reason: 'The advance is no longer paid and no release exists',
                releasedBy: null,
                releasedAt: null,
              }
            : {
                held: false,
                kind: 'advance_paid',
                reason: null,
                releasedBy: null,
                releasedAt: null,
              }) satisfies DeliveryGateStatus,
      ),
    } as unknown as DeliveryGate;
    const blocked = new DeliveryDispatchService(
      db,
      caller,
      ledger,
      changingGate,
      new AuditService(db),
      new EventsService(),
      recording(),
    );
    // Model the gate becoming blocked after reserve without mutating the immutable release row.
    expect(await changingGate.status(scopeA, changedSalesOrderId)).toMatchObject({ held: false });
    holdReturned = true;
    expect(await changingGate.status(scopeA, changedSalesOrderId)).toMatchObject({ held: true });
    await expect(
      blocked.dispatch(
        changed.created.id,
        { dispatchedOn: today(), expectedVersion: changed.reserved.version },
        randomUUID(),
      ),
    ).rejects.toMatchObject({ response: { code: 'delivery_hold' } });
    expect(changingGate.assertReleasable).toHaveBeenCalledTimes(1);
    expect(changingGate.status).toHaveBeenCalledTimes(2);
    expect(await deliveryOrdersService.get(changed.created.id)).toMatchObject({
      status: 'reserved',
    });
  });

  it('stores paid-advance and credit-term hold states in the view and dispatch audit', async () => {
    await receive(cab, '2', '200.00');
    for (const kind of ['advance_paid', 'credit_terms'] as const) {
      const { created, reserved } = await seedOrder([{ quantity: '1', itemId: cab }]);
      const gate = {
        assertReleasable: vi.fn(() => undefined),
        status: vi.fn(
          () =>
            ({
              held: false,
              kind,
              reason: null,
              releasedBy: null,
              releasedAt: null,
            }) satisfies DeliveryGateStatus,
        ),
      } as unknown as DeliveryGate;
      const service = new DeliveryDispatchService(
        db,
        caller,
        ledger,
        gate,
        new AuditService(db),
        new EventsService(),
        recording(),
      );
      const dispatched = await service.dispatch(
        created.id,
        { dispatchedOn: today(), expectedVersion: reserved.version },
        randomUUID(),
      );
      expect(dispatched.holdState).toBe(kind);
      expect((await deliveryOrdersService.get(created.id)).holdState).toBe(kind);
      const auditRows = await ownerPool.query<{ meta: { holdState: string } }>(
        "SELECT meta FROM audit.audit_events WHERE entity_id = $1 AND action = 'inventory.delivery.dispatched'",
        [created.id],
      );
      expect(auditRows.rows[0]?.meta.holdState).toBe(kind);
      expect(gate.assertReleasable).toHaveBeenCalledTimes(1);
      expect(gate.status).toHaveBeenCalledTimes(1);
    }
  });

  it('records stock cost, customer, project and warranty, and posts COGS and events once', async () => {
    const weightedCostItem = await insertId(sql`INSERT INTO app.catalog_items
      (tenant_id, code, name, item_type, tracking, unit_id, category_id, warranty_months)
      VALUES (${scopeA.tenantId}, ${`COST-${randomUUID().slice(0, 8)}`}, 'Weighted cost cable',
        'stock', 'none', ${unitId}, ${categoryId}, 12) RETURNING id`);
    await receive(weightedCostItem, '10', '1000.00');
    await receive(weightedCostItem, '5', '650.00');
    const serials = await receive(
      lap,
      '1',
      '50000.00',
      { warehouseId, locationId: mainId, batchId: null },
      [{ serialNo: 'SN-1', costNpr: '50000.00' }],
    );
    const serialId = serials.get('SN-1');
    expect(serialId).toBeTruthy();
    const { created, reserved, order, projectId } = await seedOrder(
      [
        { quantity: '3', itemId: weightedCostItem },
        { quantity: '1', itemId: lap },
      ],
      { project: true, serialIdsByItem: { [lap]: [serialId!] } },
    );
    expect(projectId).toBeTruthy();
    const posting = recording();
    const service = new DeliveryDispatchService(
      db,
      caller,
      ledger,
      realGate,
      new AuditService(db),
      new EventsService(),
      posting,
    );
    const key = randomUUID();
    const body = { dispatchedOn: today(), expectedVersion: reserved.version };
    const dispatched = await service.dispatch(created.id, body, key);
    expect(dispatched).toMatchObject({
      status: 'dispatched',
      holdState: 'no_advance',
      projectId,
    });
    expect(dispatched.dispatchedAt).toBeTruthy();
    const dispatchedBy = await ownerPool.query<{ dispatched_by: string }>(
      'SELECT dispatched_by FROM app.delivery_orders WHERE id = $1',
      [created.id],
    );
    expect(dispatchedBy.rows[0]?.dispatched_by).toBe(f.ownerUserId);
    expect(dispatched.lines.map((line) => line.costNpr)).toEqual(['330.00', '50000.00']);

    const serialLine = dispatched.lines.find((line) => line.itemId === lap);
    const serial = await ownerPool.query<{
      status: string;
      customer_party_id: string;
      sales_order_id: string;
      project_id: string | null;
      delivery_order_line_id: string | null;
      customer_warranty_until: string | null;
    }>(
      `SELECT status, customer_party_id, sales_order_id, project_id, delivery_order_line_id,
              customer_warranty_until::text AS customer_warranty_until
         FROM app.stock_serials WHERE id = $1`,
      [serialId],
    );
    expect(serial.rows[0]).toMatchObject({
      status: 'delivered',
      customer_party_id: f.customerPartyId,
      sales_order_id: order.salesOrderId,
      project_id: projectId,
      delivery_order_line_id: serialLine?.id,
      customer_warranty_until: warrantyEnd(body.dispatchedOn, 12),
    });
    const released = await ownerPool.query<{ count: string }>(
      "SELECT count(*) FROM app.stock_reservations WHERE source_type = 'delivery_order' AND source_id = $1 AND released_at IS NOT NULL",
      [created.id],
    );
    expect(released.rows[0]?.count).toBe('2');

    const replay = await service.dispatch(created.id, body, key);
    expect(replay).toEqual(dispatched);
    expect(posting.events).toHaveLength(1);
    const movements = await ownerPool.query<{ count: string }>(
      "SELECT count(*) FROM app.stock_movements WHERE source_type = 'delivery_order' AND source_id = $1",
      [created.id],
    );
    expect(movements.rows[0]?.count).toBe('2');
    await expect(service.dispatch(created.id, body, randomUUID())).rejects.toMatchObject({
      response: { code: 'conflict' },
    });
    await expect(
      service.dispatch(created.id, { ...body, expectedVersion: replay.version }, randomUUID()),
    ).rejects.toMatchObject({ response: { code: 'invalid_transition' } });

    const event = posting.events[0]!;
    expect(event).toMatchObject({
      eventType: 'supply.dispatch.confirmed',
      sourceType: 'delivery_order',
      sourceId: created.id,
      accountingDate: body.dispatchedOn,
      currency: 'NPR',
      party: { kind: 'customer', id: f.customerPartyId },
    });
    expect(event.components).toHaveLength(2);
    expect(event.components).toEqual(
      expect.arrayContaining([
        {
          key: 'cogs',
          amount: '330.00',
          amountNpr: '330.00',
          link: { ownerType: 'catalog_category', ownerId: categoryId },
          dims: { projectId },
        },
        {
          key: 'cogs',
          amount: '50000.00',
          amountNpr: '50000.00',
          link: { ownerType: 'catalog_category', ownerId: laptopCategoryId },
          dims: { projectId },
        },
      ]),
    );
    const domain = await ownerPool.query<{
      count: string;
      payload: { lines: { serialNos: string[] }[] } | null;
    }>(
      "SELECT count(*) OVER () AS count, payload FROM app.domain_events WHERE type = 'delivery_order.dispatched' AND entity_id = $1",
      [created.id],
    );
    expect(domain.rows).toHaveLength(1);
    expect(domain.rows[0]?.count).toBe('1');
    expect(domain.rows[0]?.payload?.lines[1]?.serialNos).toEqual(['SN-1']);

    await receive(cab, '2', '200.00');
    const failed = await seedOrder([{ quantity: '1', itemId: cab }]);
    const failedPosting = recording();
    failedPosting.failNext = new ConflictException({
      code: 'PERIOD_CLOSED',
      message: 'The accounting period is closed.',
    });
    const failedService = new DeliveryDispatchService(
      db,
      caller,
      ledger,
      realGate,
      new AuditService(db),
      new EventsService(),
      failedPosting,
    );
    await expect(
      failedService.dispatch(
        failed.created.id,
        { dispatchedOn: today(), expectedVersion: failed.reserved.version },
        randomUUID(),
      ),
    ).rejects.toMatchObject({
      response: { code: 'PERIOD_CLOSED' },
    });
    expect(await deliveryOrdersService.get(failed.created.id)).toMatchObject({
      status: 'reserved',
    });
    const rolledBack = await ownerPool.query<{ count: string }>(
      "SELECT count(*) FROM app.stock_movements WHERE source_type = 'delivery_order' AND source_id = $1",
      [failed.created.id],
    );
    expect(rolledBack.rows[0]?.count).toBe('0');
    expect(failedPosting.events).toEqual([]);

    const future = await seedOrder([{ quantity: '1', itemId: cab }]);
    const futureDay = kathmanduDay(new Date(Date.now() + 48 * 60 * 60 * 1000));
    const futureService = new DeliveryDispatchService(
      db,
      caller,
      ledger,
      realGate,
      new AuditService(db),
      new EventsService(),
      recording(),
    );
    await expect(
      futureService.dispatch(
        future.created.id,
        { dispatchedOn: futureDay, expectedVersion: future.reserved.version },
        randomUUID(),
      ),
    ).rejects.toMatchObject({
      response: { code: 'stock_date_in_future' },
    });
    expect(await deliveryOrdersService.get(future.created.id)).toMatchObject({
      status: 'reserved',
    });
  });

  it('returns can.openReturn === true when caller has inventory.return.manage', async () => {
    await receive(cab, '1', '100.00');
    const seeded = await seedOrder([{ quantity: '1', itemId: cab }]);
    const service = new DeliveryDispatchService(
      db,
      caller,
      ledger,
      realGate,
      new AuditService(db),
      new EventsService(),
      recording(),
    );
    grants.set('inventory.return.manage', 'all');
    try {
      const dispatched = await service.dispatch(
        seeded.created.id,
        { dispatchedOn: today(), expectedVersion: seeded.reserved.version },
        randomUUID(),
      );
      expect(dispatched.status).toBe('dispatched');
      expect(dispatched.can.openReturn).toBe(true);
    } finally {
      grants.delete('inventory.return.manage');
    }
  });
});
