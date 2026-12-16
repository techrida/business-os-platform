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
            lines: [
              { deliveryOrderLineId: first.phnLineId, quantity: '1', serialIds: [p2] },
            ],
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
            lines: [
              { deliveryOrderLineId: first.phnLineId, quantity: '1', serialIds: [p1] },
            ],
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

});
