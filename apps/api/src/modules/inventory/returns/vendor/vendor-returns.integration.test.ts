// Integration tests of the vendor return service (P7 unit S35), against the real database.
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import { ConflictException, HttpException } from '@nestjs/common';
import { sql, type SQL } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  closeReceivedGoodsFixture,
  createReceivedGoodsFixture,
  type VendorReturnsFixture,
} from './testing/received-goods-fixture';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let f: VendorReturnsFixture;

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
  f.as('warehouse');
  return f.run(async (tx) => (await tx.execute(query)).rows as T[]);
}

type ReturnLineInput = {
  receiptLineId: string;
  locationId: string;
  quantity: string;
  serialIds?: string[];
};

async function createVendorReturn(
  received: { purchaseOrderId: string },
  lines: ReturnLineInput[],
  reason = 'Wrong colour',
) {
  f.as('procurement');
  return f.service.create(
    { purchaseOrderId: received.purchaseOrderId, warehouseId: f.warehouseId, reason, lines },
    randomUUID(),
  );
}

async function dispatchVendorReturn(
  id: string,
  version: number,
  dispatchedOn?: string,
  key = randomUUID(),
) {
  f.as('warehouse');
  return f.service.dispatch(
    id,
    { expectedVersion: version, dispatchedOn: dispatchedOn ?? f.today() },
    key,
  );
}

beforeEach(async () => {
  f = await createReceivedGoodsFixture();
  f.as('procurement');
  f.useScope(f.scopeA);
});

afterAll(async () => {
  await closeReceivedGoodsFixture();
});

describe('vendor returns integration', () => {
  it('A1 opens a draft from a confirmed goods receipt', async () => {
    const received = await f.receiveGoods({
      cabQuantity: '10',
      cabUnitPrice: '100.00',
      phnSerials: ['R-1', 'R-2'],
      phnUnitPrice: '5000.00',
    });
    f.as('procurement');
    const source = await f.sources.source({ receiptId: received.receiptId });
    expect(source).toMatchObject({
      receiptId: received.receiptId,
      purchaseOrderId: received.purchaseOrderId,
      warehouseId: f.warehouseId,
      sourceReturnLineId: null,
    });
    const cabSource = source.lines.find((l) => l.receiptLineId === received.cabReceiptLineId);
    const phnSource = source.lines.find((l) => l.receiptLineId === received.phnReceiptLineId);
    expect(cabSource).toMatchObject({
      itemId: f.items.cab,
      receivedQuantity: '10.0000',
      onOpenReturns: '0.0000',
      returnable: '10.0000',
      tracking: 'none',
    });
    expect(cabSource?.places).toEqual([
      expect.objectContaining({
        locationId: f.mainId,
        locationKind: 'storage',
        available: '10.0000',
      }),
    ]);
    expect(phnSource?.serials.map((s) => s.serialNo).sort()).toEqual(['R-1', 'R-2']);

    const r1 = await f.serialId('R-1');
    const view = await f.service.create(
      {
        purchaseOrderId: received.purchaseOrderId,
        warehouseId: f.warehouseId,
        reason: 'Wrong colour',
        lines: [
          { receiptLineId: received.cabReceiptLineId, locationId: f.mainId, quantity: '3' },
          {
            receiptLineId: received.phnReceiptLineId,
            locationId: f.mainId,
            quantity: '1',
            serialIds: [r1],
          },
        ],
      },
      randomUUID(),
    );
    expect(view).toMatchObject({
      kind: 'vendor',
      status: 'draft',
      number: null,
      partyName: f.vendorName,
      sourceNumber: received.purchaseOrderNumber,
    });
    expect(view.can.dispatch).toBe(false);
    expect(view.lines).toHaveLength(2);
    expect(view.lines.find((l) => l.receiptLineId === received.phnReceiptLineId)).toMatchObject({
      quantity: '1.0000',
      tracking: 'serial',
      serials: [{ id: r1, serialNo: 'R-1' }],
    });
  });

  it('A2 refuses more than received, counting other live vendor returns', async () => {
    const received = await f.receiveGoods({
      cabQuantity: '10',
      cabUnitPrice: '100.00',
      phnSerials: ['R-1', 'R-2'],
      phnUnitPrice: '5000.00',
    });
    const body = (
      lines: {
        receiptLineId: string;
        locationId: string;
        quantity: string;
        serialIds?: string[];
      }[],
    ) => ({
      purchaseOrderId: received.purchaseOrderId,
      warehouseId: f.warehouseId,
      reason: 'Wrong colour',
      lines,
    });
    f.as('procurement');
    expect(
      await failure(
        f.service.create(
          body([
            { receiptLineId: received.cabReceiptLineId, locationId: f.mainId, quantity: '11' },
          ]),
          randomUUID(),
        ),
      ),
    ).toMatchObject({ status: 422, code: 'over_return' });

    const first = await f.service.create(
      body([{ receiptLineId: received.cabReceiptLineId, locationId: f.mainId, quantity: '6' }]),
      randomUUID(),
    );
    expect(
      await failure(
        f.service.create(
          body([{ receiptLineId: received.cabReceiptLineId, locationId: f.mainId, quantity: '5' }]),
          randomUUID(),
        ),
      ),
    ).toMatchObject({ status: 422, code: 'over_return' });

    await f.customerReturns.cancel(
      first.id,
      { reason: 'No longer needed', expectedVersion: first.version },
      randomUUID(),
    );
    const accepted = await f.service.create(
      body([{ receiptLineId: received.cabReceiptLineId, locationId: f.mainId, quantity: '5' }]),
      randomUUID(),
    );
    expect(accepted.status).toBe('draft');

    const r1 = await f.serialId('R-1');
    await f.service.create(
      body([
        {
          receiptLineId: received.phnReceiptLineId,
          locationId: f.mainId,
          quantity: '1',
          serialIds: [r1],
        },
      ]),
      randomUUID(),
    );
    expect(
      await failure(
        f.service.create(
          body([
            {
              receiptLineId: received.phnReceiptLineId,
              locationId: f.mainId,
              quantity: '1',
              serialIds: [r1],
            },
          ]),
          randomUUID(),
        ),
      ),
    ).toMatchObject({ status: 422, code: 'over_return' });
  });

  it('A3 refuses units not in stock from this receipt line', async () => {
    const received = await f.receiveGoods({
      cabQuantity: '10',
      cabUnitPrice: '100.00',
      phnSerials: ['R-1', 'R-2'],
      phnUnitPrice: '5000.00',
    });
    const other = await f.receiveGoods({
      cabQuantity: '2',
      cabUnitPrice: '100.00',
      phnSerials: ['R-9'],
      phnUnitPrice: '5000.00',
    });
    const r9 = await f.serialId('R-9');
    const r1 = await f.serialId('R-1');
    const draftOrder = await f.createGoodsOrder({
      cabUnitPrice: '100.00',
      phnUnitPrice: '5000.00',
    });
    f.as('warehouse');
    const draft = await f.receipts.create(
      {
        purchaseOrderId: draftOrder.purchaseOrderId,
        kind: 'goods',
        receivedAt: f.today(),
        warehouseId: f.warehouseId,
        lines: [{ poLineId: draftOrder.cabPoLineId, quantity: '1', locationId: f.mainId }],
      },
      randomUUID(),
    );
    f.as('procurement');
    const body = (
      lines: {
        receiptLineId: string;
        locationId: string;
        quantity: string;
        serialIds?: string[];
      }[],
    ) => ({
      purchaseOrderId: received.purchaseOrderId,
      warehouseId: f.warehouseId,
      reason: 'Wrong colour',
      lines,
    });
    expect(
      await failure(
        f.service.create(
          body([
            {
              receiptLineId: received.phnReceiptLineId,
              locationId: f.mainId,
              quantity: '1',
              serialIds: [r9],
            },
          ]),
          randomUUID(),
        ),
      ),
    ).toMatchObject({ status: 409, code: 'serial_not_available' });
    expect(
      await failure(
        f.service.create(
          body([
            {
              receiptLineId: received.phnReceiptLineId,
              locationId: f.mainId,
              quantity: '1',
            },
          ]),
          randomUUID(),
        ),
      ),
    ).toMatchObject({ status: 422, code: 'serials_required' });
    expect(
      await failure(
        f.service.create(
          body([
            {
              receiptLineId: received.cabReceiptLineId,
              locationId: f.mainId,
              quantity: '1',
              serialIds: [r1],
            },
          ]),
          randomUUID(),
        ),
      ),
    ).toMatchObject({ status: 400, code: 'bad_request' });
    expect(
      await failure(
        f.service.create(
          body([
            {
              receiptLineId: received.cabReceiptLineId,
              locationId: f.otherMainId,
              quantity: '1',
            },
          ]),
          randomUUID(),
        ),
      ),
    ).toMatchObject({ status: 400, code: 'bad_request' });
    expect(
      await failure(
        f.service.create(
          {
            purchaseOrderId: draftOrder.purchaseOrderId,
            warehouseId: f.warehouseId,
            reason: 'Wrong colour',
            lines: [
              {
                receiptLineId: draft.lines[0]!.id,
                locationId: f.mainId,
                quantity: '1',
              },
            ],
          },
          randomUUID(),
        ),
      ),
    ).toMatchObject({ status: 409, code: 'invalid_transition' });
    expect(
      await failure(
        f.service.create(
          body([
            {
              receiptLineId: other.cabReceiptLineId,
              locationId: f.mainId,
              quantity: '1',
            },
          ]),
          randomUUID(),
        ),
      ),
    ).toMatchObject({ status: 400, code: 'bad_request' });
  });

  it('A4 dispatch refuses stock that is no longer on hand', async () => {
    const received = await f.receiveGoods({
      cabQuantity: '10',
      cabUnitPrice: '100.00',
      phnSerials: ['R-1', 'R-2'],
      phnUnitPrice: '5000.00',
    });
    f.as('procurement');
    const created = await f.service.create(
      {
        purchaseOrderId: received.purchaseOrderId,
        warehouseId: f.warehouseId,
        reason: 'Wrong colour',
        lines: [{ receiptLineId: received.cabReceiptLineId, locationId: f.mainId, quantity: '8' }],
      },
      randomUUID(),
    );
    f.as('warehouse');
    await f.run((tx) =>
      f.ledger.move(
        tx,
        f.scopeA,
        f.actor(),
        { sourceType: 'stock_transfer', sourceId: randomUUID(), occurredOn: f.today() },
        [
          {
            sourceLineId: randomUUID(),
            itemId: f.items.cab,
            from: f.places.main,
            to: f.places.shelf,
            quantity: '5',
          },
        ],
      ),
    );
    expect(
      await failure(
        f.service.dispatch(
          created.id,
          { expectedVersion: created.version, dispatchedOn: f.today() },
          randomUUID(),
        ),
      ),
    ).toMatchObject({ status: 409, code: 'stock_insufficient' });
    f.as('procurement');
    expect((await f.read.get(created.id)).status).toBe('draft');
    const movements = await rows<{ id: string }>(
      sql`SELECT id FROM app.stock_movements WHERE source_id = ${created.id}`,
    );
    expect(movements).toHaveLength(0);
  });

  it('A5 dispatch takes stock out at cost, numbers the return and posts once', async () => {
    const received = await f.receiveGoods({
      cabQuantity: '10',
      cabUnitPrice: '100.00',
      phnSerials: ['R-1', 'R-2'],
      phnUnitPrice: '5000.00',
    });
    const r1 = await f.serialId('R-1');
    const created = await createVendorReturn(received, [
      { receiptLineId: received.cabReceiptLineId, locationId: f.mainId, quantity: '3' },
      {
        receiptLineId: received.phnReceiptLineId,
        locationId: f.mainId,
        quantity: '1',
        serialIds: [r1],
      },
    ]);
    const dispatched = await dispatchVendorReturn(created.id, created.version);
    expect(dispatched.status).toBe('dispatched');
    expect(dispatched.number?.startsWith('RTV')).toBe(true);
    expect(dispatched.dispatchedOn).toBe(f.today());

    const movements = await rows<{
      movement_type: string;
      item_id: string;
      quantity: string;
      value_npr: string;
      location_id: string;
    }>(
      sql`SELECT movement_type, item_id, quantity, value_npr, location_id FROM app.stock_movements
          WHERE source_type = 'stock_return' AND source_id = ${created.id}`,
    );
    expect(movements).toHaveLength(2);
    expect(movements.find((m) => m.item_id === f.items.cab)).toMatchObject({
      movement_type: 'vendor_return',
      quantity: '-3.0000',
      value_npr: '-300.00',
      location_id: f.mainId,
    });
    expect(movements.find((m) => m.item_id === f.items.phn)).toMatchObject({
      movement_type: 'vendor_return',
      quantity: '-1.0000',
      value_npr: '-5000.00',
    });

    const serials = await rows<{ status: string }>(
      sql`SELECT status FROM app.stock_serials WHERE id = ${r1}`,
    );
    expect(serials[0]?.status).toBe('returned_to_vendor');

    expect(
      dispatched.lines.find((l) => l.receiptLineId === received.cabReceiptLineId),
    ).toMatchObject({
      valueNpr: '300.00',
      unbilledValueNpr: '300.00',
      billedValueNpr: '0.00',
    });
    expect(
      dispatched.lines.find((l) => l.receiptLineId === received.phnReceiptLineId),
    ).toMatchObject({
      valueNpr: '5000.00',
      unbilledValueNpr: '5000.00',
      billedValueNpr: '0.00',
    });

    const returnedEvents = f.posting.events.filter(
      (e) => e.eventType === 'supply.vendor_return.dispatched',
    );
    expect(returnedEvents).toHaveLength(1);
    expect(returnedEvents[0]).toMatchObject({
      eventType: 'supply.vendor_return.dispatched',
      party: { kind: 'vendor', id: f.vendorId },
      components: [
        {
          key: 'unbilled',
          amount: '5300.00',
          amountNpr: '5300.00',
          link: { ownerType: 'catalog_category', ownerId: f.categoryId },
        },
      ],
    });
    const audit = await f.ownerPool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM audit.audit_events
        WHERE entity_id = $1 AND action = 'inventory.return.dispatched'`,
      [created.id],
    );
    expect(audit.rows[0]?.n).toBe(1);
  });

  it('A6 the billed part is what the vendor already billed', async () => {
    const received = await f.receiveGoods({
      cabQuantity: '10',
      cabUnitPrice: '100.00',
      phnSerials: ['R-1', 'R-2'],
      phnUnitPrice: '5000.00',
    });
    await f.approvedBill({
      purchaseOrderId: received.purchaseOrderId,
      poLineId: received.cabPoLineId,
      quantity: '8',
    });
    await f.approvedBill({
      purchaseOrderId: received.purchaseOrderId,
      poLineId: received.cabPoLineId,
      quantity: '2',
      status: 'draft',
    });
    const created = await createVendorReturn(received, [
      { receiptLineId: received.cabReceiptLineId, locationId: f.mainId, quantity: '4' },
    ]);
    const dispatched = await dispatchVendorReturn(created.id, created.version);
    expect(dispatched.lines[0]).toMatchObject({
      valueNpr: '400.00',
      unbilledValueNpr: '200.00',
      billedValueNpr: '200.00',
    });
    expect(dispatched.creditPending).toBe(true);
    expect(f.posting.events.at(-1)?.components).toMatchObject([
      {
        key: 'unbilled',
        amount: '200.00',
        amountNpr: '200.00',
        link: { ownerType: 'catalog_category', ownerId: f.categoryId },
      },
      {
        key: 'billed',
        amount: '200.00',
        amountNpr: '200.00',
        link: { ownerType: 'catalog_category', ownerId: f.categoryId },
      },
    ]);
  });

  it('A7 a second return takes the unbilled part that is left', async () => {
    const received = await f.receiveGoods({
      cabQuantity: '10',
      cabUnitPrice: '100.00',
      phnSerials: ['R-1', 'R-2'],
      phnUnitPrice: '5000.00',
    });
    await f.approvedBill({
      purchaseOrderId: received.purchaseOrderId,
      poLineId: received.cabPoLineId,
      quantity: '7',
    });
    const first = await createVendorReturn(received, [
      { receiptLineId: received.cabReceiptLineId, locationId: f.mainId, quantity: '2' },
    ]);
    const firstDispatched = await dispatchVendorReturn(first.id, first.version);
    expect(firstDispatched.lines[0]).toMatchObject({
      valueNpr: '200.00',
      unbilledValueNpr: '200.00',
      billedValueNpr: '0.00',
    });

    const second = await createVendorReturn(received, [
      { receiptLineId: received.cabReceiptLineId, locationId: f.mainId, quantity: '2' },
    ]);
    const secondDispatched = await dispatchVendorReturn(second.id, second.version);
    expect(secondDispatched.lines[0]).toMatchObject({
      valueNpr: '200.00',
      unbilledValueNpr: '100.00',
      billedValueNpr: '100.00',
    });
  });

  it('A8 a second dispatch changes nothing; the key replays', async () => {
    const received = await f.receiveGoods({
      cabQuantity: '10',
      cabUnitPrice: '100.00',
      phnSerials: ['R-1', 'R-2'],
      phnUnitPrice: '5000.00',
    });
    const created = await createVendorReturn(received, [
      { receiptLineId: received.cabReceiptLineId, locationId: f.mainId, quantity: '2' },
    ]);
    const key = randomUUID();
    const first = await dispatchVendorReturn(created.id, created.version, undefined, key);
    expect(await failure(dispatchVendorReturn(created.id, first.version))).toMatchObject({
      status: 409,
      code: 'invalid_transition',
    });
    const replay = await dispatchVendorReturn(created.id, created.version, undefined, key);
    expect(replay).toEqual(first);

    expect(
      f.posting.events.filter((e) => e.eventType === 'supply.vendor_return.dispatched'),
    ).toHaveLength(1);
    const movements = await rows<{ id: string }>(
      sql`SELECT id FROM app.stock_movements
          WHERE source_type = 'stock_return' AND source_id = ${created.id}`,
    );
    expect(movements).toHaveLength(1);
  });

  it('A9 settles with a credit note of the same vendor only', async () => {
    const received = await f.receiveGoods({
      cabQuantity: '10',
      cabUnitPrice: '100.00',
      phnSerials: ['R-1', 'R-2'],
      phnUnitPrice: '5000.00',
    });
    await f.approvedBill({
      purchaseOrderId: received.purchaseOrderId,
      poLineId: received.cabPoLineId,
      quantity: '8',
    });
    const created = await createVendorReturn(received, [
      { receiptLineId: received.cabReceiptLineId, locationId: f.mainId, quantity: '4' },
    ]);
    const dispatched = await dispatchVendorReturn(created.id, created.version);
    expect(dispatched.creditPending).toBe(true);

    const otherVendorCredit = await f.approvedBill({
      purchaseOrderId: received.purchaseOrderId,
      poLineId: received.cabPoLineId,
      quantity: '1',
      kind: 'vendor_credit_note',
      status: 'draft',
      vendorId: f.otherVendorId,
    });
    f.as('procurement');
    expect(
      await failure(
        f.service.settle(
          created.id,
          { expectedVersion: dispatched.version, creditDocumentId: otherVendorCredit },
          randomUUID(),
        ),
      ),
    ).toMatchObject({ status: 400, code: 'bad_request' });

    const voidedCredit = await f.approvedBill({
      purchaseOrderId: received.purchaseOrderId,
      poLineId: received.cabPoLineId,
      quantity: '1',
      kind: 'vendor_credit_note',
      status: 'voided',
    });
    f.as('procurement');
    expect(
      await failure(
        f.service.settle(
          created.id,
          { expectedVersion: dispatched.version, creditDocumentId: voidedCredit },
          randomUUID(),
        ),
      ),
    ).toMatchObject({ status: 400, code: 'bad_request' });

    const credit = await f.approvedBill({
      purchaseOrderId: received.purchaseOrderId,
      poLineId: received.cabPoLineId,
      quantity: '1',
      kind: 'vendor_credit_note',
      status: 'draft',
    });
    f.as('procurement');
    const settled = await f.service.settle(
      created.id,
      { expectedVersion: dispatched.version, creditDocumentId: credit },
      randomUUID(),
    );
    expect(settled).toMatchObject({
      status: 'settled',
      creditDocumentId: credit,
      creditPending: false,
    });
    f.as('procurement');
    expect(
      await failure(
        f.service.settle(
          created.id,
          { expectedVersion: settled.version, creditDocumentId: credit },
          randomUUID(),
        ),
      ),
    ).toMatchObject({ status: 409, code: 'invalid_transition' });
    const audit = await f.ownerPool.query<{ meta: { creditDocumentId?: string } }>(
      `SELECT meta FROM audit.audit_events
        WHERE entity_id = $1 AND action = 'inventory.return.settled'`,
      [created.id],
    );
    expect(audit.rows).toHaveLength(1);
    expect(audit.rows[0]?.meta.creditDocumentId).toBe(credit);
  });

  it('A10 settles with a replacement receipt of the same order on or after dispatch', async () => {
    const received = await f.receiveGoods({
      cabQuantity: '10',
      cabUnitPrice: '100.00',
      phnSerials: ['R-1', 'R-2'],
      phnUnitPrice: '5000.00',
    });
    const draft = await createVendorReturn(received, [
      { receiptLineId: received.cabReceiptLineId, locationId: f.mainId, quantity: '1' },
    ]);
    f.as('procurement');
    expect(
      await failure(
        f.service.settle(
          draft.id,
          { expectedVersion: draft.version, replacementReceiptId: received.receiptId },
          randomUUID(),
        ),
      ),
    ).toMatchObject({ status: 409, code: 'invalid_transition' });

    const created = await createVendorReturn(received, [
      { receiptLineId: received.cabReceiptLineId, locationId: f.mainId, quantity: '1' },
    ]);
    const dispatched = await dispatchVendorReturn(created.id, created.version);

    const otherOrder = await f.receiveGoods({
      cabQuantity: '1',
      cabUnitPrice: '100.00',
      phnSerials: [],
      phnUnitPrice: '5000.00',
    });
    f.as('procurement');
    expect(
      await failure(
        f.service.settle(
          created.id,
          { expectedVersion: dispatched.version, replacementReceiptId: otherOrder.receiptId },
          randomUUID(),
        ),
      ),
    ).toMatchObject({ status: 400, code: 'bad_request' });

    const day = new Date(`${f.today()}T12:00:00Z`);
    day.setUTCDate(day.getUTCDate() - 1);
    const yesterday = day.toISOString().slice(0, 10);
    const older = await f.receiveGoods({
      purchaseOrderId: received.purchaseOrderId,
      cabQuantity: '1',
      cabUnitPrice: '100.00',
      phnSerials: [],
      phnUnitPrice: '5000.00',
      receivedAt: yesterday,
    });
    f.as('procurement');
    expect(
      await failure(
        f.service.settle(
          created.id,
          { expectedVersion: dispatched.version, replacementReceiptId: older.receiptId },
          randomUUID(),
        ),
      ),
    ).toMatchObject({ status: 400, code: 'bad_request' });

    const todayReceipt = await f.receiveGoods({
      purchaseOrderId: received.purchaseOrderId,
      cabQuantity: '1',
      cabUnitPrice: '100.00',
      phnSerials: [],
      phnUnitPrice: '5000.00',
      receivedAt: f.today(),
    });
    f.as('procurement');
    const settled = await f.service.settle(
      created.id,
      { expectedVersion: dispatched.version, replacementReceiptId: todayReceipt.receiptId },
      randomUUID(),
    );
    expect(settled).toMatchObject({
      status: 'settled',
      replacementReceiptId: todayReceipt.receiptId,
    });
  });

  it('A11 a replaced serial re-enters on the new receipt', async () => {
    const received = await f.receiveGoods({
      cabQuantity: '1',
      cabUnitPrice: '100.00',
      phnSerials: ['R-1', 'R-2'],
      phnUnitPrice: '5000.00',
    });
    const r1 = await f.serialId('R-1');
    const created = await createVendorReturn(received, [
      {
        receiptLineId: received.phnReceiptLineId,
        locationId: f.mainId,
        quantity: '1',
        serialIds: [r1],
      },
    ]);
    const dispatched = await dispatchVendorReturn(created.id, created.version);
    expect(dispatched.status).toBe('dispatched');

    const replacement = await f.receiveGoods({
      purchaseOrderId: received.purchaseOrderId,
      cabQuantity: '1',
      cabUnitPrice: '100.00',
      phnSerials: ['R-1'],
      phnUnitPrice: '5000.00',
    });
    const serial = await rows<{ status: string; location_id: string; receipt_line_id: string }>(
      sql`SELECT status, location_id, receipt_line_id FROM app.stock_serials WHERE id = ${r1}`,
    );
    expect(serial[0]).toEqual({
      status: 'in_stock',
      location_id: f.mainId,
      receipt_line_id: replacement.phnReceiptLineId,
    });

    f.as('procurement');
    const settled = await f.service.settle(
      created.id,
      { expectedVersion: dispatched.version, replacementReceiptId: replacement.receiptId },
      randomUUID(),
    );
    expect(settled.status).toBe('settled');
  });

  it('A12 opens from a customer-return line and finishes that line', async () => {
    const received = await f.receiveGoods({
      cabQuantity: '1',
      cabUnitPrice: '100.00',
      phnSerials: ['R-1', 'R-2'],
      phnUnitPrice: '5000.00',
    });
    const { returnId, lineId } = await f.customerLineAwaitingVendor('R-2');
    const r2 = await f.serialId('R-2');

    f.as('procurement');
    const source = await f.sources.source({ returnLineId: lineId });
    expect(source).toMatchObject({
      purchaseOrderId: received.purchaseOrderId,
      warehouseId: f.warehouseId,
      sourceReturnLineId: lineId,
    });
    expect(source.lines).toHaveLength(1);
    const sourceLine = source.lines[0]!;
    expect(sourceLine).toMatchObject({
      receiptLineId: received.phnReceiptLineId,
      tracking: 'serial',
      receivedQuantity: '2.0000',
      returnable: '2.0000',
    });
    expect(sourceLine.places).toEqual([
      expect.objectContaining({
        locationId: f.quarantineId,
        locationCode: 'QUARANTINE',
        locationKind: 'quarantine',
        available: '1.0000',
      }),
    ]);
    expect(sourceLine.serials).toEqual([{ id: r2, serialNo: 'R-2', locationId: f.quarantineId }]);

    f.as('procurement');
    const baseBody = {
      purchaseOrderId: received.purchaseOrderId,
      warehouseId: f.warehouseId,
      reason: 'Returned to vendor',
      sourceReturnLineId: lineId,
    };
    expect(
      await failure(
        f.service.create(
          {
            ...baseBody,
            lines: [
              {
                receiptLineId: sourceLine.receiptLineId,
                locationId: f.quarantineId,
                quantity: '2',
                serialIds: [r2],
              },
            ],
          },
          randomUUID(),
        ),
      ),
    ).toMatchObject({ status: 400, code: 'bad_request' });
    expect(
      await failure(
        f.service.create(
          {
            ...baseBody,
            lines: [
              {
                receiptLineId: sourceLine.receiptLineId,
                locationId: f.mainId,
                quantity: '1',
                serialIds: [r2],
              },
            ],
          },
          randomUUID(),
        ),
      ),
    ).toMatchObject({ status: 400, code: 'bad_request' });

    f.as('procurement');
    const created = await f.service.create(
      {
        ...baseBody,
        lines: [
          {
            receiptLineId: sourceLine.receiptLineId,
            locationId: f.quarantineId,
            quantity: '1',
            serialIds: [r2],
          },
        ],
      },
      randomUUID(),
    );
    expect(created.status).toBe('draft');
    const customerLineRows = await rows<{ disposition_document_id: string }>(
      sql`SELECT disposition_document_id FROM app.stock_return_lines WHERE id = ${lineId}`,
    );
    expect(customerLineRows[0]?.disposition_document_id).toBe(created.id);
    f.as('procurement');
    expect((await f.read.get(returnId)).status).toBe('closed');

    f.as('procurement');
    expect(
      await failure(
        f.service.create(
          {
            ...baseBody,
            lines: [
              {
                receiptLineId: sourceLine.receiptLineId,
                locationId: f.quarantineId,
                quantity: '1',
                serialIds: [r2],
              },
            ],
          },
          randomUUID(),
        ),
      ),
    ).toMatchObject({
      status: 409,
      code: 'invalid_transition',
      message: 'This line is not waiting for a return to vendor.',
    });

    const dispatched = await dispatchVendorReturn(created.id, created.version);
    expect(dispatched.status).toBe('dispatched');
    const serial = await rows<{ status: string }>(
      sql`SELECT status FROM app.stock_serials WHERE id = ${r2}`,
    );
    expect(serial[0]?.status).toBe('returned_to_vendor');
    const movements = await rows<{ movement_type: string; location_id: string }>(
      sql`SELECT movement_type, location_id FROM app.stock_movements
          WHERE source_type = 'stock_return' AND source_id = ${created.id}`,
    );
    expect(movements).toEqual([{ movement_type: 'vendor_return', location_id: f.quarantineId }]);
  });

  it('A13 scope and permissions of the view', async () => {
    const received = await f.receiveGoods({
      cabQuantity: '10',
      cabUnitPrice: '100.00',
      phnSerials: ['R-1', 'R-2'],
      phnUnitPrice: '5000.00',
    });
    await f.approvedBill({
      purchaseOrderId: received.purchaseOrderId,
      poLineId: received.cabPoLineId,
      quantity: '8',
    });
    const draft = await createVendorReturn(received, [
      { receiptLineId: received.cabReceiptLineId, locationId: f.mainId, quantity: '1' },
    ]);
    f.as('procurement');
    f.useScope(f.scopeB);
    expect(await failure(f.read.get(draft.id))).toMatchObject({ status: 404, code: 'not_found' });
    f.useScope(f.scopeA);

    f.as('warehouse');
    const warehouseView = await f.read.get(draft.id);
    expect(warehouseView.can).toMatchObject({ dispatch: true, settle: false, cancel: false });

    const billed = await createVendorReturn(received, [
      { receiptLineId: received.cabReceiptLineId, locationId: f.mainId, quantity: '4' },
    ]);
    const dispatched = await dispatchVendorReturn(billed.id, billed.version);
    f.as('procurement');
    const procurementView = await f.read.get(billed.id);
    expect(procurementView.can).toMatchObject({ dispatch: false, settle: true });
    expect(procurementView.creditPending).toBe(true);
    for (const line of procurementView.lines) {
      expect('valueNpr' in line).toBe(false);
      expect('billedValueNpr' in line).toBe(false);
      expect('unbilledValueNpr' in line).toBe(false);
    }
    void dispatched;

    const order = await f.createGoodsOrder({
      cabUnitPrice: '100.00',
      phnUnitPrice: '5000.00',
    });
    f.as('procurement');
    const [srvLine] = await f.run(async (tx) => {
      const result = await tx.execute<{ id: string }>(sql`
        INSERT INTO app.purchase_order_lines
          (tenant_id, organization_id, purchase_order_id, purchase_request_id, line_no, kind, description, uom,
           ordered_quantity, unit_price, tax_code_id, gross, tax_amount, line_total, requires_serials, item_id)
        SELECT tenant_id, organization_id, purchase_order_id, purchase_request_id, 3, 'goods', 'Service',
               'pcs', 1, 100, tax_code_id, 100, 13, 113, false, ${f.items.srv}
          FROM app.purchase_order_lines
         WHERE tenant_id = ${f.scopeA.tenantId} AND organization_id = ${f.scopeA.organizationId}
           AND purchase_order_id = ${order.purchaseOrderId} AND line_no = 1
        RETURNING id
      `);
      return result.rows;
    });
    f.as('warehouse');
    const srvReceipt = await f.receipts.create(
      {
        purchaseOrderId: order.purchaseOrderId,
        kind: 'goods',
        receivedAt: f.today(),
        lines: [{ poLineId: srvLine!.id, quantity: '1' }],
      },
      randomUUID(),
    );
    f.as('warehouse');
    await f.receipts.confirm(srvReceipt.id, randomUUID());
    f.as('procurement');
    expect(
      await failure(
        f.service.create(
          {
            purchaseOrderId: order.purchaseOrderId,
            warehouseId: f.warehouseId,
            reason: 'Wrong item',
            lines: [
              {
                receiptLineId: srvReceipt.lines[0]!.id,
                locationId: f.mainId,
                quantity: '1',
              },
            ],
          },
          randomUUID(),
        ),
      ),
    ).toMatchObject({ status: 422, code: 'item_not_stock' });
  });

  it('A14 a closed period rolls the dispatch back', async () => {
    const received = await f.receiveGoods({
      cabQuantity: '10',
      cabUnitPrice: '100.00',
      phnSerials: ['R-1', 'R-2'],
      phnUnitPrice: '5000.00',
    });
    const r1 = await f.serialId('R-1');
    const created = await createVendorReturn(received, [
      {
        receiptLineId: received.phnReceiptLineId,
        locationId: f.mainId,
        quantity: '1',
        serialIds: [r1],
      },
    ]);
    f.posting.failNext = new ConflictException({ code: 'PERIOD_CLOSED' });
    expect(await failure(dispatchVendorReturn(created.id, created.version))).toMatchObject({
      status: 409,
      code: 'PERIOD_CLOSED',
    });
    f.posting.failNext = null;

    f.as('procurement');
    const view = await f.read.get(created.id);
    expect(view.status).toBe('draft');
    expect(view.number).toBeNull();
    const movements = await rows<{ id: string }>(
      sql`SELECT id FROM app.stock_movements WHERE source_id = ${created.id}`,
    );
    expect(movements).toHaveLength(0);
    const serial = await rows<{ status: string }>(
      sql`SELECT status FROM app.stock_serials WHERE id = ${r1}`,
    );
    expect(serial[0]?.status).toBe('in_stock');
  });
});
