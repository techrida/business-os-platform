import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import {
  cashAccounts,
  paymentRequests,
  payoutLines,
  payouts,
  postingEvents,
  vendorBankAccounts,
} from '@bos/db';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { updateVersioned } from '../../../platform/db/idempotency';
import { systemActor, withTx } from '../../../platform/db/tx';
import type { PostingEventRow } from '../../ledger/ledger.service';
import { createLoaderHarness, type LoaderHarness } from './test/harness';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 180_000 });

let h: LoaderHarness;

beforeAll(async () => {
  h = await createLoaderHarness(drizzle);
});

afterAll(async () => {
  await h?.stop();
});

describe('vendor payment loader', () => {
  it('P3 links a cash payout to its cash account', async () => {
    const w = await h.newWorld();
    const payoutId = randomUUID();
    const [cash] = await withTx(h.db, w.scope, w.user, (tx) =>
      tx
        .insert(cashAccounts)
        .values({
          ...w.scope,
          name: `F17 payout cash ${randomUUID().slice(0, 8)}`,
          currency: 'NPR',
        })
        .returning({ id: cashAccounts.id }),
    );
    const [vendorBank] = await withTx(h.db, w.scope, w.user, (tx) =>
      tx
        .insert(vendorBankAccounts)
        .values({
          tenantId: w.scope.tenantId,
          vendorId: w.vendorId,
          bankName: 'Fixture Bank',
          accountName: 'Fixture vendor account',
          accountNumberEnc: Buffer.from([0]),
          accountFingerprint: `f17-${randomUUID()}`,
          last4: '4321',
          proposedBy: w.user.id,
          proposedVia: 'staff',
        })
        .returning({ id: vendorBankAccounts.id }),
    );
    const amount = '125.00';
    const actor = w.user;
    const event = await withTx(h.db, w.scope, actor, async (tx) => {
      const [request] = await tx
        .insert(paymentRequests)
        .values({
          ...w.scope,
          vendorId: w.vendorId,
          paymentType: 'settlement',
          currency: 'NPR',
          totalAmount: amount,
          fromBankAccountId: w.bankAccountId,
          vendorBankAccountId: vendorBank!.id,
          bankLast4: '4321',
          status: 'approved',
          requestedBy: w.user.id,
        })
        .returning({ id: paymentRequests.id });
      await tx.insert(payouts).values({
        ...w.scope,
        id: payoutId,
        payeeKind: 'vendor',
        vendorId: w.vendorId,
        paymentRequestId: request!.id,
        method: 'cash',
        fromBankAccountId: null,
        fromCashAccountId: cash!.id,
        currency: 'NPR',
        amount,
        paidOn: '2026-12-10',
        recordedBy: w.user.id,
      });
      const { item } = await h.ledger.openItem(tx, w.scope, actor, {
        side: 'payable',
        direction: 'debit',
        partyId: w.vendorId,
        sourceType: 'vendor_payment',
        sourceId: payoutId,
        currency: 'NPR',
        amount,
        amountNpr: amount,
        fxRate: '1',
        documentDate: '2026-12-10',
        accountingDate: '2026-12-10',
      });
      await tx.insert(payoutLines).values({
        ...w.scope,
        payoutId,
        lineNo: 1,
        sourceKind: 'open_item',
        openItemId: item.id,
        amount,
      });
      await updateVersioned(tx, payouts, payoutId, 1, {
        status: 'confirmed',
        number: `PV-F17-${randomUUID().slice(0, 8)}`,
        seq: 1,
        fiscalYear: `2083/84-${randomUUID().slice(0, 8)}`,
        confirmedBy: w.verifierUserId,
        confirmedAt: new Date(),
        fxRate: '1.000000',
        amountNpr: amount,
        updatedAt: new Date(),
      });
      return h.ledger.recordEvent(tx, w.scope, actor, {
        sourceType: 'vendor_payment',
        sourceId: payoutId,
        event: 'vendor_payment_made',
        accountingDate: '2026-12-10',
      });
    });
    const [eventRow] = await withTx(
      h.db,
      w.scope,
      systemActor('vendor-payment-loader-test'),
      (tx) => tx.select().from(postingEvents).where(eq(postingEvents.id, event.event.id)),
    );
    const loader = h.loaders.loaderFor(eventRow!.event)!;
    const loaded = await withTx(h.db, w.scope, systemActor('vendor-payment-loader-test'), (tx) =>
      loader.load(tx, w.scope, eventRow as PostingEventRow),
    );
    expect(loaded?.components[0]).toMatchObject({
      key: 'paid',
      link: { ownerType: 'cash_account', ownerId: cash!.id },
    });
    expect(typeof loaded?.components[0]?.dims?.openItemId).toBe('string');
  });
});
