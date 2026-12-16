// Integration tests of the vendor return service (P7 unit S35), against the real database.
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import { HttpException } from '@nestjs/common';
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
});
