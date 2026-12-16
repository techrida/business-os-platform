// Integration tests of the customer return service (P7 unit S34), against the real database.
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import { ConflictException, HttpException } from '@nestjs/common';
import { sql, type SQL } from 'drizzle-orm';

import { SUPPLY_CUSTOMER_RETURN_RECEIVED } from '@bos/contracts';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { loadDeliveryOrderView } from '../deliveries/delivery-orders.read';
import {
  insertConfirmedSalesOrder,
  insertDeliveryOrderLine,
} from '../deliveries/testing/delivery-order-fixture';
import {
  closeDispatchedDeliveryFixture,
  createDispatchedDeliveryFixture,
  type ReturnsFixture,
} from './testing/dispatched-delivery-fixture';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let f: ReturnsFixture;

async function failure(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    if (error instanceof HttpException) {
      const body = error.getResponse() as {
        code?: string;
        message?: string;
        reason?: string;
      };
      return {
        status: error.getStatus(),
        code: body.code,
        message: body.message ?? '',
        reason: body.reason,
      };
    }
    return { message: error instanceof Error ? error.message : String(error) };
  }
  throw new Error('expected a failure');
}

async function rows<T extends Record<string, unknown>>(query: SQL): Promise<T[]> {
  return f.run(async (tx) => (await tx.execute(query)).rows as T[]);
}

async function serialId(serialNo: string): Promise<string> {
  const [row] = await rows<{ id: string }>(sql`
    SELECT id FROM app.stock_serials
    WHERE tenant_id = ${f.scopeA.tenantId} AND organization_id = ${f.scopeA.organizationId}
      AND serial_no = ${serialNo}
  `);
  if (!row) throw new Error(`serial ${serialNo} not found`);
  return row.id;
}

async function createReturn(
  deliveryOrderId: string,
  lines: { deliveryOrderLineId: string; quantity: string; serialIds?: string[] }[],
  reason = 'Damaged',
) {
  f.as('sales');
  return f.service.create({ deliveryOrderId, reason, lines }, randomUUID());
}

async function authorise(id: string, version: number) {
  f.as('sales');
  return f.service.authorise(id, { expectedVersion: version }, randomUUID());
}

async function receive(id: string, version: number, key = randomUUID()) {
  f.as('warehouse');
  return f.service.receive(id, { expectedVersion: version, receivedOn: f.today() }, key);
}

async function disposeLine(
  id: string,
  lineId: string,
  body: {
    disposition: 'restock' | 'scrap' | 'return_to_vendor';
    toLocationId?: string;
    expectedVersion: number;
  },
) {
  f.as('warehouse');
  return f.service.dispose(id, lineId, body, randomUUID());
}

async function submitAdjustment(id: string) {
  f.as('accountant');
  const fileId = await f.cleanFile(id);
  await f.adjustments.linkFile(id, { documentId: fileId }, randomUUID());
  const draft = await f.adjustments.get(id);
  await f.adjustments.submit(id, { expectedVersion: draft.version }, randomUUID());
}

beforeEach(async () => {
  f = await createDispatchedDeliveryFixture();
  f.as('sales');
  f.useScope(f.scopeA);
});

afterAll(async () => {
  await closeDispatchedDeliveryFixture();
});

describe('customer returns integration', () => {
  it('A1 creates a draft return from a dispatched delivery order', async () => {
    const { deliveryOrderId, cabLineId, phnLineId } = await f.dispatchedDelivery({
      cabQuantity: '4',
      phnSerials: ['P-1'],
    });
    f.as('sales');
    const p1 = await serialId('P-1');
    const view = await f.service.create(
      {
        deliveryOrderId,
        reason: 'Damaged',
        lines: [
          { deliveryOrderLineId: cabLineId, quantity: '2' },
          { deliveryOrderLineId: phnLineId, quantity: '1', serialIds: [p1] },
        ],
      },
      randomUUID(),
    );
    expect(view).toMatchObject({
      status: 'draft',
      number: null,
      sourceNumber: 'DO-T-1',
      partyName: f.customerName,
      creditPending: false,
    });
    expect(view.lines).toHaveLength(2);
    const cab = view.lines.find((l) => l.deliveryOrderLineId === cabLineId);
    const phn = view.lines.find((l) => l.deliveryOrderLineId === phnLineId);
    expect(cab).toMatchObject({ quantity: '2.0000', tracking: 'none' });
    expect(phn).toMatchObject({
      quantity: '1.0000',
      tracking: 'serial',
      serials: [{ id: p1, serialNo: 'P-1' }],
    });
  });
  it('A2 refuses more than delivered, counting other live returns', async () => {
    const { deliveryOrderId, cabLineId } = await f.dispatchedDelivery({
      cabQuantity: '4',
      phnSerials: [],
    });
    expect(
      await failure(
        f.service.create(
          {
            deliveryOrderId,
            reason: 'Damaged',
            lines: [{ deliveryOrderLineId: cabLineId, quantity: '5' }],
          },
          randomUUID(),
        ),
      ),
    ).toMatchObject({ status: 422, code: 'over_return' });
    const first = await f.service.create(
      {
        deliveryOrderId,
        reason: 'Damaged',
        lines: [{ deliveryOrderLineId: cabLineId, quantity: '3' }],
      },
      randomUUID(),
    );
    expect(
      await failure(
        f.service.create(
          {
            deliveryOrderId,
            reason: 'Damaged',
            lines: [{ deliveryOrderLineId: cabLineId, quantity: '2' }],
          },
          randomUUID(),
        ),
      ),
    ).toMatchObject({ status: 422, code: 'over_return' });
    f.as('sales');
    const cancelled = await f.service.cancel(
      first.id,
      { expectedVersion: first.version, reason: 'Mistake' },
      randomUUID(),
    );
    expect(cancelled.status).toBe('cancelled');
    const second = await f.service.create(
      {
        deliveryOrderId,
        reason: 'Damaged',
        lines: [{ deliveryOrderLineId: cabLineId, quantity: '2' }],
      },
      randomUUID(),
    );
    expect(second.status).toBe('draft');
  });

  it('A3 refuses serials not delivered on the line or already on a live return', async () => {
    const first = await f.dispatchedDelivery({ cabQuantity: '1', phnSerials: ['P-1'] });
    const p1 = await serialId('P-1');
    const p2 = await serialId('P-2');
    expect(
      await failure(
        f.service.create(
          {
            deliveryOrderId: first.deliveryOrderId,
            reason: 'Damaged',
            lines: [{ deliveryOrderLineId: first.phnLineId, quantity: '1', serialIds: [p2] }],
          },
          randomUUID(),
        ),
      ),
    ).toMatchObject({
      status: 409,
      code: 'serial_not_available',
      message: 'A chosen serial number was not delivered on this line.',
    });
    const draft = await f.service.create(
      {
        deliveryOrderId: first.deliveryOrderId,
        reason: 'Damaged',
        lines: [{ deliveryOrderLineId: first.phnLineId, quantity: '1', serialIds: [p1] }],
      },
      randomUUID(),
    );
    expect(draft.status).toBe('draft');
    expect(
      await failure(
        f.service.create(
          {
            deliveryOrderId: first.deliveryOrderId,
            reason: 'Damaged',
            lines: [{ deliveryOrderLineId: first.phnLineId, quantity: '1', serialIds: [p1] }],
          },
          randomUUID(),
        ),
      ),
    ).toMatchObject({ status: 422, code: 'over_return' });
    const second = await f.dispatchedDelivery({ cabQuantity: '1', phnSerials: ['P-2'] });
    expect(
      await failure(
        f.service.create(
          {
            deliveryOrderId: second.deliveryOrderId,
            reason: 'Damaged',
            lines: [{ deliveryOrderLineId: second.phnLineId, quantity: '1' }],
          },
          randomUUID(),
        ),
      ),
    ).toMatchObject({
      status: 422,
      code: 'serials_required',
      message: 'Line 1: choose 1 serial numbers.',
    });
  });

  it('A4 refuses a delivery order that was not dispatched', async () => {
    const order = await f.run((tx) =>
      insertConfirmedSalesOrder(tx, f.scopeA, f.orderSeed, [
        { quantity: '2', supplyKind: 'goods', catalogItemId: f.items.cab },
      ]),
    );
    const draft = await f.run((tx) =>
      insertDeliveryOrderLine(tx, f.scopeA, {
        salesOrderId: order.salesOrderId,
        itemId: f.items.cab,
        warehouseId: f.warehouseId,
        createdBy: f.users.warehouse,
        quantity: '2',
      }),
    );
    f.as('sales');
    expect(
      await failure(
        f.service.create(
          {
            deliveryOrderId: draft.deliveryOrderId,
            reason: 'Damaged',
            lines: [{ deliveryOrderLineId: draft.deliveryOrderLineId, quantity: '1' }],
          },
          randomUUID(),
        ),
      ),
    ).toMatchObject({
      status: 409,
      code: 'invalid_transition',
      message: 'Goods can be returned only from a dispatched delivery order.',
    });
  });

  it('A5 receive moves stock into quarantine at the delivery cost and posts once', async () => {
    const d = await f.dispatchedDelivery({ cabQuantity: '4', phnSerials: ['P-1'] });
    const p1 = await serialId('P-1');
    const [deliveryLine] = await rows<{ cost_npr: string }>(sql`
      SELECT cost_npr FROM app.delivery_order_lines
      WHERE tenant_id = ${f.scopeA.tenantId} AND organization_id = ${f.scopeA.organizationId}
        AND id = ${d.cabLineId}
    `);
    expect(deliveryLine?.cost_npr).toBe('400.00');
    const created = await createReturn(d.deliveryOrderId, [
      { deliveryOrderLineId: d.cabLineId, quantity: '2' },
      { deliveryOrderLineId: d.phnLineId, quantity: '1', serialIds: [p1] },
    ]);
    const auth = await authorise(created.id, created.version);
    expect(auth.number?.startsWith('RMA')).toBe(true);
    const rec = await receive(auth.id, auth.version);
    expect(rec.status).toBe('received');
    const cab = rec.lines.find((l) => l.deliveryOrderLineId === d.cabLineId);
    const phn = rec.lines.find((l) => l.deliveryOrderLineId === d.phnLineId);
    expect(cab?.valueNpr).toBe('200.00');
    expect(phn?.valueNpr).toBe('500.00');

    const movements = await rows<{
      movement_type: string;
      quantity: string;
      value_npr: string;
      item_id: string;
      location_id: string;
    }>(sql`
      SELECT movement_type, quantity, value_npr, item_id, location_id
      FROM app.stock_movements
      WHERE tenant_id = ${f.scopeA.tenantId} AND organization_id = ${f.scopeA.organizationId}
        AND source_type = 'stock_return' AND source_id = ${rec.id}
    `);
    expect(movements).toHaveLength(2);
    expect(movements).toEqual(
      expect.arrayContaining([
        {
          movement_type: 'customer_return',
          quantity: '2.0000',
          value_npr: '200.00',
          item_id: f.items.cab,
          location_id: f.quarantineId,
        },
        {
          movement_type: 'customer_return',
          quantity: '1.0000',
          value_npr: '500.00',
          item_id: f.items.phn,
          location_id: f.quarantineId,
        },
      ]),
    );
    const [unit] = await rows<{ status: string; location_id: string; warehouse_id: string }>(sql`
      SELECT status, location_id, warehouse_id FROM app.stock_serials WHERE id = ${p1}
    `);
    expect(unit).toMatchObject({
      status: 'quarantine',
      location_id: f.quarantineId,
      warehouse_id: f.warehouseId,
    });
    const [avail] = await f.availability.forItems(f.scopeA, [f.items.cab]);
    expect(avail?.available).toBe('6.0000');
    expect(f.posting.events).toHaveLength(1);
    expect(f.posting.events[0]).toMatchObject({
      eventType: SUPPLY_CUSTOMER_RETURN_RECEIVED,
      party: { kind: 'customer', id: f.customerPartyId },
      components: [
        {
          key: 'cogs_returned',
          amount: '700.00',
          amountNpr: '700.00',
          link: { ownerType: 'catalog_category', ownerId: f.categoryId },
        },
      ],
    });
  });

  it('A6 the last partial return takes the remainder of the delivery cost', async () => {
    const d = await f.dispatchedDelivery({ cabQuantity: '3', phnSerials: [] });
    await f.run(async (tx) => {
      await tx.execute(sql`
        UPDATE app.delivery_order_lines SET cost_npr = 100.00
        WHERE tenant_id = ${f.scopeA.tenantId} AND organization_id = ${f.scopeA.organizationId}
          AND id = ${d.cabLineId}
      `);
    });
    const first = await createReturn(d.deliveryOrderId, [
      { deliveryOrderLineId: d.cabLineId, quantity: '1' },
    ]);
    const firstAuth = await authorise(first.id, first.version);
    const firstRec = await receive(firstAuth.id, firstAuth.version);
    expect(firstRec.lines[0]?.valueNpr).toBe('33.33');
    const second = await createReturn(d.deliveryOrderId, [
      { deliveryOrderLineId: d.cabLineId, quantity: '2' },
    ]);
    const secondAuth = await authorise(second.id, second.version);
    const secondRec = await receive(secondAuth.id, secondAuth.version);
    expect(secondRec.lines[0]?.valueNpr).toBe('66.67');
    expect(
      Number(firstRec.lines[0]?.valueNpr ?? '0') + Number(secondRec.lines[0]?.valueNpr ?? '0'),
    ).toBe(100);
  });

  it('A7 a second receive changes nothing', async () => {
    const d = await f.dispatchedDelivery({ cabQuantity: '4', phnSerials: [] });
    const created = await createReturn(d.deliveryOrderId, [
      { deliveryOrderLineId: d.cabLineId, quantity: '2' },
    ]);
    const auth = await authorise(created.id, created.version);
    const key = randomUUID();
    const first = await receive(auth.id, auth.version, key);
    expect(first.status).toBe('received');
    const err = await failure(receive(auth.id, first.version));
    expect(err).toMatchObject({
      status: 409,
      code: 'invalid_transition',
      message: 'This return cannot be received now.',
    });
    const replay = await receive(auth.id, auth.version, key);
    expect(replay).toEqual(first);
    const movements = await rows<{ id: string }>(sql`
      SELECT id FROM app.stock_movements
      WHERE tenant_id = ${f.scopeA.tenantId} AND organization_id = ${f.scopeA.organizationId}
        AND source_type = 'stock_return' AND source_id = ${auth.id}
    `);
    expect(movements).toHaveLength(1);
    expect(f.posting.events).toHaveLength(1);
  });

  it('A8 restock moves the line from quarantine to a storage location and closes when all done', async () => {
    const d = await f.dispatchedDelivery({ cabQuantity: '1', phnSerials: [] });
    const created = await createReturn(d.deliveryOrderId, [
      { deliveryOrderLineId: d.cabLineId, quantity: '1' },
    ]);
    const auth = await authorise(created.id, created.version);
    const rec = await receive(auth.id, auth.version);
    const line = rec.lines[0]!;
    expect(
      await failure(
        disposeLine(rec.id, line.id, {
          disposition: 'restock',
          toLocationId: f.quarantineId,
          expectedVersion: rec.version,
        }),
      ),
    ).toMatchObject({
      status: 400,
      code: 'bad_request',
      message: 'Stock can be restocked only into a storage location.',
    });
    const closed = await disposeLine(rec.id, line.id, {
      disposition: 'restock',
      toLocationId: f.shelfId,
      expectedVersion: rec.version,
    });
    expect(closed.status).toBe('closed');
    const movements = await rows<{
      movement_type: string;
      location_id: string;
      value_npr: string;
    }>(sql`
      SELECT movement_type, location_id, value_npr FROM app.stock_movements
      WHERE tenant_id = ${f.scopeA.tenantId} AND organization_id = ${f.scopeA.organizationId}
        AND source_type = 'stock_return' AND source_id = ${rec.id}
    `);
    const out = movements.find((m) => m.movement_type === 'transfer_out');
    const back = movements.find((m) => m.movement_type === 'transfer_in');
    expect(out).toMatchObject({ location_id: f.quarantineId });
    expect(back).toMatchObject({ location_id: f.shelfId });
    expect(Number(out?.value_npr)).toBe(0);
    expect(Number(back?.value_npr)).toBe(0);
    const audit = await f.ownerPool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM audit.audit_events
       WHERE tenant_id = $1 AND entity_id = $2 AND action = 'inventory.return.closed'`,
      [f.scopeA.tenantId, rec.id],
    );
    expect(audit.rows[0]?.n).toBe(1);
  });

  it('A9 scrap creates a draft adjustment from quarantine and the approval scraps the units', async () => {
    const d = await f.dispatchedDelivery({ cabQuantity: '1', phnSerials: ['P-1'] });
    const p1 = await serialId('P-1');
    const created = await createReturn(d.deliveryOrderId, [
      { deliveryOrderLineId: d.phnLineId, quantity: '1', serialIds: [p1] },
    ]);
    const auth = await authorise(created.id, created.version);
    const rec = await receive(auth.id, auth.version);
    const line = rec.lines[0]!;
    const after = await disposeLine(rec.id, line.id, {
      disposition: 'scrap',
      expectedVersion: rec.version,
    });
    const adjId = after.lines[0]!.dispositionDocumentId!;
    expect(after.lines[0]).toMatchObject({
      disposition: 'scrap',
      dispositionDocumentId: adjId,
    });
    const [adj] = await rows<{
      source: string;
      source_id: string;
      status: string;
      reason_code: string;
    }>(sql`
      SELECT source, source_id, status, reason_code FROM app.stock_adjustments
      WHERE tenant_id = ${f.scopeA.tenantId} AND organization_id = ${f.scopeA.organizationId}
        AND id = ${adjId}
    `);
    expect(adj).toMatchObject({
      source: 'return',
      source_id: rec.id,
      status: 'draft',
      reason_code: 'scrap',
    });
    const adjLines = await rows<{
      item_id: string;
      location_id: string;
      quantity_delta: string;
      serial_no: string | null;
    }>(sql`
      SELECT l.item_id, l.location_id, l.quantity_delta, s.serial_no
      FROM app.stock_adjustment_lines l
      LEFT JOIN app.stock_adjustment_serials s
        ON s.tenant_id = l.tenant_id AND s.organization_id = l.organization_id
       AND s.stock_adjustment_line_id = l.id
      WHERE l.tenant_id = ${f.scopeA.tenantId} AND l.organization_id = ${f.scopeA.organizationId}
        AND l.stock_adjustment_id = ${adjId}
    `);
    expect(adjLines).toEqual([
      {
        item_id: f.items.phn,
        location_id: f.quarantineId,
        quantity_delta: '-1.0000',
        serial_no: 'P-1',
      },
    ]);
    const [before] = await rows<{ disposition_at: string | null }>(sql`
      SELECT disposition_at FROM app.stock_return_lines WHERE id = ${line.id}
    `);
    expect(before?.disposition_at).toBeNull();
    await submitAdjustment(adjId);
    f.as('finance');
    await f.act(adjId, 'approve');
    f.as('management');
    await f.act(adjId, 'approve');
    const [unit] = await rows<{ status: string }>(sql`
      SELECT status FROM app.stock_serials WHERE id = ${p1}
    `);
    expect(unit?.status).toBe('scrapped');
    const done = await f.read.get(rec.id);
    expect(done.status).toBe('closed');
    const [lineDone] = await rows<{ disposition_at: string | null }>(sql`
      SELECT disposition_at FROM app.stock_return_lines WHERE id = ${line.id}
    `);
    expect(lineDone?.disposition_at).not.toBeNull();
  });

  it('A10 a rejected scrap re-opens the line; an open scrap blocks a new decision', async () => {
    const d = await f.dispatchedDelivery({ cabQuantity: '1', phnSerials: ['P-1'] });
    const p1 = await serialId('P-1');
    const created = await createReturn(d.deliveryOrderId, [
      { deliveryOrderLineId: d.cabLineId, quantity: '1' },
      { deliveryOrderLineId: d.phnLineId, quantity: '1', serialIds: [p1] },
    ]);
    const auth = await authorise(created.id, created.version);
    const rec = await receive(auth.id, auth.version);
    const phnLine = rec.lines.find((l) => l.tracking === 'serial')!;
    const cabLine = rec.lines.find((l) => l.tracking === 'none')!;
    const afterScrap = await disposeLine(rec.id, phnLine.id, {
      disposition: 'scrap',
      expectedVersion: rec.version,
    });
    const adj1 = afterScrap.lines.find((l) => l.id === phnLine.id)!.dispositionDocumentId!;
    expect(
      await failure(
        disposeLine(rec.id, phnLine.id, {
          disposition: 'scrap',
          expectedVersion: afterScrap.version,
        }),
      ),
    ).toMatchObject({
      status: 409,
      code: 'invalid_transition',
      message: 'The scrap adjustment of this line is still open.',
    });
    await submitAdjustment(adj1);
    f.as('finance');
    await f.act(adj1, 'reject', 'Not needed');
    const reopened = await f.read.get(rec.id);
    expect(reopened.lines.find((l) => l.id === phnLine.id)).toMatchObject({
      disposition: null,
      dispositionDocumentId: null,
    });
    const restocked = await disposeLine(rec.id, phnLine.id, {
      disposition: 'restock',
      toLocationId: f.shelfId,
      expectedVersion: reopened.version,
    });
    expect(restocked.status).toBe('received');
    const afterCabScrap = await disposeLine(restocked.id, cabLine.id, {
      disposition: 'scrap',
      expectedVersion: restocked.version,
    });
    const adj2 = afterCabScrap.lines.find((l) => l.id === cabLine.id)!.dispositionDocumentId!;
    f.as('accountant');
    const adj2View = await f.adjustments.get(adj2);
    await f.adjustments.discard(adj2, { expectedVersion: adj2View.version }, randomUUID());
    const afterDiscard = await f.read.get(rec.id);
    expect(afterDiscard.status).toBe('received');
    expect(afterDiscard.lines.find((l) => l.id === cabLine.id)).toMatchObject({
      disposition: null,
      dispositionDocumentId: null,
    });
    const audit = await f.ownerPool.query<{
      meta: { lineId?: string; outcome?: string };
    }>(
      `SELECT meta FROM audit.audit_events
       WHERE tenant_id = $1 AND entity_id = $2 AND action = 'inventory.return.line_decided'`,
      [f.scopeA.tenantId, rec.id],
    );
    expect(
      audit.rows.some((r) => r.meta?.lineId === cabLine.id && r.meta?.outcome === 'rejected'),
    ).toBe(true);
  });

  it('A11 return to vendor waits for S35 and completeVendorDisposition finishes it', async () => {
    const d = await f.dispatchedDelivery({ cabQuantity: '1', phnSerials: ['P-1'] });
    const p1 = await serialId('P-1');
    const created = await createReturn(d.deliveryOrderId, [
      { deliveryOrderLineId: d.cabLineId, quantity: '1' },
      { deliveryOrderLineId: d.phnLineId, quantity: '1', serialIds: [p1] },
    ]);
    const auth = await authorise(created.id, created.version);
    const rec = await receive(auth.id, auth.version);
    const cabLine = rec.lines.find((l) => l.tracking === 'none')!;
    const phnLine = rec.lines.find((l) => l.tracking === 'serial')!;
    const rtv = await disposeLine(rec.id, cabLine.id, {
      disposition: 'return_to_vendor',
      expectedVersion: rec.version,
    });
    expect(rtv.status).toBe('received');
    expect(rtv.lines.find((l) => l.id === cabLine.id)).toMatchObject({
      disposition: 'return_to_vendor',
      dispositionDocumentId: null,
    });
    const [cabRow] = await rows<{ disposition_at: string | null }>(sql`
      SELECT disposition_at FROM app.stock_return_lines WHERE id = ${cabLine.id}
    `);
    expect(cabRow?.disposition_at).toBeNull();
    const restockOther = await disposeLine(rtv.id, phnLine.id, {
      disposition: 'restock',
      toLocationId: f.shelfId,
      expectedVersion: rtv.version,
    });
    expect(restockOther.status).toBe('received');
    const rtvAgain = await disposeLine(restockOther.id, cabLine.id, {
      disposition: 'return_to_vendor',
      expectedVersion: restockOther.version,
    });
    expect(rtvAgain.lines.find((l) => l.id === cabLine.id)).toMatchObject({
      disposition: 'return_to_vendor',
      dispositionDocumentId: null,
    });
    const vendorReturnId = randomUUID();
    await f.run((tx) =>
      f.service.completeVendorDisposition(tx, f.scopeA, cabLine.id, vendorReturnId),
    );
    const done = await f.read.get(rec.id);
    expect(done.status).toBe('closed');
    expect(done.lines.find((l) => l.id === cabLine.id)).toMatchObject({
      disposition: 'return_to_vendor',
      dispositionDocumentId: vendorReturnId,
    });
    expect(
      await failure(
        f.run((tx) => f.service.completeVendorDisposition(tx, f.scopeA, cabLine.id, randomUUID())),
      ),
    ).toMatchObject({
      status: 409,
      code: 'invalid_transition',
      message: 'This line has already been decided.',
    });
  });

  it('A12 links a credit note of the same customer once', async () => {
    const d = await f.dispatchedDelivery({ cabQuantity: '4', phnSerials: [] });
    const created = await createReturn(d.deliveryOrderId, [
      { deliveryOrderLineId: d.cabLineId, quantity: '2' },
    ]);
    const auth = await authorise(created.id, created.version);
    expect(auth.creditPending).toBe(true);
    const other = await f.seedCreditNote({ customerPartyId: f.otherCustomerPartyId });
    expect(
      await failure(
        f.service.linkCredit(
          auth.id,
          { creditDocumentId: other, expectedVersion: auth.version },
          randomUUID(),
        ),
      ),
    ).toMatchObject({ status: 404, code: 'not_found', message: 'Credit note not found' });
    const credit = await f.seedCreditNote({ customerPartyId: f.customerPartyId });
    f.as('sales');
    const linked = await f.service.linkCredit(
      auth.id,
      { creditDocumentId: credit, expectedVersion: auth.version },
      randomUUID(),
    );
    expect(linked.creditDocumentId).toBe(credit);
    expect(linked.creditPending).toBe(false);
    const audit = await f.ownerPool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM audit.audit_events
       WHERE tenant_id = $1 AND entity_id = $2 AND action = 'inventory.return.credit_linked'`,
      [f.scopeA.tenantId, auth.id],
    );
    expect(audit.rows[0]?.n).toBe(1);
    expect(
      await failure(
        f.service.linkCredit(
          auth.id,
          { creditDocumentId: credit, expectedVersion: linked.version },
          randomUUID(),
        ),
      ),
    ).toMatchObject({
      status: 409,
      code: 'conflict',
      message: 'A credit note is already linked to this return.',
    });
  });

  it("A13 cancel, scope and the delivery order's openReturn", async () => {
    const d = await f.dispatchedDelivery({ cabQuantity: '4', phnSerials: [] });
    const draft = await createReturn(d.deliveryOrderId, [
      { deliveryOrderLineId: d.cabLineId, quantity: '1' },
    ]);
    f.as('sales');
    const cancelled = await f.service.cancel(
      draft.id,
      { expectedVersion: draft.version, reason: 'Mistake' },
      randomUUID(),
    );
    expect(cancelled).toMatchObject({ status: 'cancelled', cancelReason: 'Mistake' });
    const created = await createReturn(d.deliveryOrderId, [
      { deliveryOrderLineId: d.cabLineId, quantity: '2' },
    ]);
    const auth = await authorise(created.id, created.version);
    const rec = await receive(auth.id, auth.version);
    f.as('sales');
    expect(
      await failure(
        f.service.cancel(
          rec.id,
          { expectedVersion: rec.version, reason: 'Too late' },
          randomUUID(),
        ),
      ),
    ).toMatchObject({
      status: 409,
      code: 'invalid_transition',
      message: 'This return cannot be cancelled now.',
    });
    f.useScope(f.scopeB);
    expect(await failure(f.read.get(rec.id))).toMatchObject({
      status: 404,
      code: 'not_found',
      message: 'Return not found',
    });
    f.useScope(f.scopeA);
    const view = await f.run((tx) =>
      loadDeliveryOrderView(tx, f.scopeA, d.deliveryOrderId, {
        showCost: true,
        mayPrepare: false,
        mayDispatch: false,
        mayAcknowledge: false,
        mayReturn: true,
      }),
    );
    expect(view.can.openReturn).toBe(true);
    expect(view.lines.find((l) => l.id === d.cabLineId)?.undeliveredQuantity).toBe('0.0000');
    const order = await f.run((tx) =>
      insertConfirmedSalesOrder(tx, f.scopeA, f.orderSeed, [
        { quantity: '2', supplyKind: 'goods', catalogItemId: f.items.cab },
      ]),
    );
    const draftOrder = await f.run((tx) =>
      insertDeliveryOrderLine(tx, f.scopeA, {
        salesOrderId: order.salesOrderId,
        itemId: f.items.cab,
        warehouseId: f.warehouseId,
        createdBy: f.users.warehouse,
        quantity: '1',
      }),
    );
    const draftView = await f.run((tx) =>
      loadDeliveryOrderView(tx, f.scopeA, draftOrder.deliveryOrderId, {
        showCost: true,
        mayPrepare: true,
        mayDispatch: false,
        mayAcknowledge: false,
        mayReturn: true,
      }),
    );
    expect(draftView.can.openReturn).toBe(false);
  });

  it('A14 a closed period rolls the receipt back', async () => {
    const d = await f.dispatchedDelivery({ cabQuantity: '2', phnSerials: ['P-1'] });
    const p1 = await serialId('P-1');
    const created = await createReturn(d.deliveryOrderId, [
      { deliveryOrderLineId: d.cabLineId, quantity: '1' },
      { deliveryOrderLineId: d.phnLineId, quantity: '1', serialIds: [p1] },
    ]);
    const auth = await authorise(created.id, created.version);
    f.posting.failNext = new ConflictException({ code: 'PERIOD_CLOSED' });
    expect(await failure(receive(auth.id, auth.version))).toMatchObject({
      status: 409,
      code: 'PERIOD_CLOSED',
    });
    const still = await f.read.get(auth.id);
    expect(still.status).toBe('authorised');
    const movements = await rows<{ id: string }>(sql`
      SELECT id FROM app.stock_movements
      WHERE tenant_id = ${f.scopeA.tenantId} AND organization_id = ${f.scopeA.organizationId}
        AND source_type = 'stock_return' AND source_id = ${auth.id}
    `);
    expect(movements).toHaveLength(0);
    const [unit] = await rows<{ status: string }>(sql`
      SELECT status FROM app.stock_serials WHERE id = ${p1}
    `);
    expect(unit?.status).toBe('delivered');
  });
});
