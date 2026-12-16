// The default inventory adapters (P7 S00): receiving and availability do nothing, posting checks the event and records
// nothing, the serial register refuses every call with 409 serial_not_available. Pure, no database.
// Run with: pnpm --filter @bos/api exec vitest run src/modules/inventory/ports/noop-adapters.test.ts
import { ConflictException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';

import type { Actor, DbTransaction, TxScope } from '../../../platform/db/tx';
import { NoopSerialRegisterAdapter } from './noop-serial-register.adapter';
import { NoopStockAvailabilityAdapter } from './noop-stock-availability.adapter';
import { NoopStockPostingAdapter } from './noop-stock-posting.adapter';
import { NoopStockReceivingAdapter } from './noop-stock-receiving.adapter';
import type { SerialDocumentRef } from './serial-register.port';
import type { PostingEventV2 } from './stock-posting.port';

const tx = {} as DbTransaction;
const scope: TxScope = { tenantId: 't', organizationId: 'o' };
const actor = {} as Actor;

const document: SerialDocumentRef = { documentType: 'receipt', documentId: 'r1' };

function postingEvent(over: Partial<PostingEventV2> = {}): PostingEventV2 {
  return {
    eventType: 'supply.stock.adjusted',
    sourceType: 'stock_adjustment',
    sourceId: 'a1',
    accountingDate: '2026-12-05',
    documentDate: '2026-12-05',
    currency: 'NPR',
    fxRate: '1',
    components: [{ key: 'stock', amount: '10.00', amountNpr: '10.00' }],
    ...over,
  };
}

async function conflictOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected a rejection');
}

describe('default inventory adapters (P7)', () => {
  it('the receiving adapter records nothing', async () => {
    const adapter = new NoopStockReceivingAdapter();
    await expect(
      adapter.postReceipt(tx, scope, actor, {
        receiptId: 'r1',
        receiptNumber: 'GRN-1',
        occurredOn: '2026-12-05',
        warehouseId: 'w1',
        vendorId: 'v1',
        currency: 'NPR',
        fxRate: '1',
        fxSource: null,
        fxDate: null,
        lines: [],
      }),
    ).resolves.toBeUndefined();
    await expect(
      adapter.postReceiptReversal(tx, scope, actor, {
        receiptId: 'r2',
        receiptNumber: 'GRN-2',
        reversesReceiptId: 'r1',
        occurredOn: '2026-12-05',
        vendorId: 'v1',
        forwardPosted: false,
        lines: [],
      }),
    ).resolves.toBeUndefined();
  });

  describe('the posting adapter checks the event and records nothing', () => {
    const adapter = new NoopStockPostingAdapter();

    it('records nothing for a valid event', async () => {
      await expect(adapter.post(tx, scope, actor, postingEvent())).resolves.toEqual({
        created: false,
        accountingDate: '2026-12-05',
      });
    });

    it('refuses an unknown event type', async () => {
      await expect(
        adapter.post(tx, scope, actor, postingEvent({ eventType: 'supply.unknown' })),
      ).rejects.toThrow('Unknown stock posting event type: supply.unknown');
    });

    it.each(['0.00', '-5.00', 'abc'])('refuses the amount %s', async (amount) => {
      await expect(
        adapter.post(
          tx,
          scope,
          actor,
          postingEvent({ components: [{ key: 'stock', amount, amountNpr: '10.00' }] }),
        ),
      ).rejects.toThrow('Stock posting amounts must be positive decimals: stock');
    });
  });

  it('the serial register refuses every call', async () => {
    const adapter = new NoopSerialRegisterAdapter();
    const place = { warehouseId: 'w1', locationId: 'l1', batchId: null };
    const calls: Promise<unknown>[] = [
      adapter.enter(tx, scope, actor, {
        itemId: 'i1',
        place,
        toStatus: 'in_stock',
        units: [{ serialNo: 'SN-1', costNpr: '10.00' }],
        receiptLineId: null,
        vendorId: null,
        vendorWarrantyUntil: null,
        movementId: 'm1',
        document,
      }),
      adapter.change(tx, scope, actor, {
        itemId: 'i1',
        serialIds: ['s1'],
        toStatus: 'delivered',
        place: null,
        movementId: null,
        document,
      }),
      adapter.adjustCost(tx, scope, actor, [{ serialId: 's1', deltaNpr: '1.00' }]),
    ];
    for (const call of calls) {
      const error = await conflictOf(call);
      expect(error).toBeInstanceOf(ConflictException);
      expect((error as ConflictException).getResponse()).toMatchObject({
        code: 'serial_not_available',
      });
    }
  });

  it('availability has no rows', async () => {
    await expect(new NoopStockAvailabilityAdapter().forItems(scope, ['a'])).resolves.toEqual([]);
  });
});
