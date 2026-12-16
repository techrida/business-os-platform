// Integration test of LedgerService on a real postgres:16-alpine (Testcontainers, needs Docker in WSL).
// Run with: pnpm --filter @bos/api exec vitest run src/modules/ledger/ledger.integration.test.ts
//
// Real: migrations through 0019_open_items as bos_owner, every query as bos_app (append-only privileges, the
// match and cap triggers, the open_item_balances view), withTx with a system actor. Replays, the parallel
// allocation race and the lock order only show up against a real database.
import { randomUUID } from 'node:crypto';

import { type FiscalPeriodStatus, type PostingEventV2 } from '@bos/contracts';
import {
  createParty,
  createStaffUser,
  createTenantWithEntity,
  fiscalPeriods,
  fiscalYears,
  glBooks,
  openItemAllocations,
  postingEvents,
} from '@bos/db';
import { BadRequestException } from '@nestjs/common';
import { and, eq, inArray } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { type Db } from '../../platform/db/db.module';
import { type TxScope, systemActor, withTx } from '../../platform/db/tx';
import { LedgerError, LedgerService, type OpenItemInput } from './ledger.service';
import { LockOrderError } from './lock-order';
import { type PeriodGuardOptions } from './period-guard';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let testDb: TestDatabase;
let appPool: Pool;
let db: Db;
const ledger = new LedgerService();
const actor = systemActor('ledger-test');

interface World {
  scope: TxScope;
  idpOrgId: string;
  customer: string;
  otherCustomer: string;
  vendor: string;
}

/** Each test uses its own tenant, so no test sees another's rows. */
async function newWorld(): Promise<World> {
  const { tenantId, organizationId, idpOrgId } = await createTenantWithEntity(appPool);
  const customer = await createParty(appPool, { tenantId, organizationId, kind: 'customer' });
  const otherCustomer = await createParty(appPool, { tenantId, organizationId, kind: 'customer' });
  const vendor = await createParty(appPool, { tenantId, organizationId, kind: 'vendor' });
  return {
    scope: { tenantId, organizationId },
    idpOrgId,
    customer: customer.partyId,
    otherCustomer: otherCustomer.partyId,
    vendor: vendor.partyId,
  };
}

/** An NPR receivable item: a tax invoice (debit) or a payment (credit). */
function receivable(
  partyId: string,
  direction: 'debit' | 'credit',
  amount: string,
  over: Partial<OpenItemInput> = {},
): OpenItemInput {
  return {
    side: 'receivable',
    direction,
    partyId,
    sourceType: direction === 'debit' ? 'tax_invoice' : 'payment',
    sourceId: randomUUID(),
    currency: 'NPR',
    amount,
    amountNpr: amount,
    fxRate: '1',
    documentDate: '2026-11-09',
    accountingDate: '2026-11-09',
    ...over,
  };
}

function inTx<T>(w: World, fn: Parameters<typeof withTx<T>>[3]): Promise<T> {
  return withTx(db, w.scope, actor, fn);
}

async function open(w: World, input: OpenItemInput): Promise<string> {
  const { item } = await inTx(w, (tx) => ledger.openItem(tx, w.scope, actor, input));
  return item.id;
}

async function openAmount(w: World, id: string): Promise<string | undefined> {
  const amounts = await inTx(w, (tx) => ledger.openAmounts(tx, w.scope, [id]));
  return amounts.get(id);
}

async function legacyAllocation(
  w: World,
  debitItemId: string,
  creditItemId: string,
  amount: string,
) {
  const [allocation] = await inTx(w, (tx) =>
    tx
      .insert(openItemAllocations)
      .values({
        tenantId: w.scope.tenantId,
        organizationId: w.scope.organizationId,
        debitItemId,
        creditItemId,
        amount,
      })
      .returning(),
  );
  if (!allocation) throw new Error('legacy allocation insert returned no row');
  return allocation;
}

/** The LedgerError code a promise rejects with, or 'resolved'. */
async function codeOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
    return 'resolved';
  } catch (error) {
    return error instanceof LedgerError ? error.code : `not a LedgerError: ${String(error)}`;
  }
}

beforeAll(async () => {
  testDb = await createTestDatabase();

  const admin = new Pool({ connectionString: testDb.adminUrl, max: 1 });
  await admin.end();

  const bosAdmin = new Pool({ connectionString: testDb.adminUrl, max: 1 });
  await bosAdmin.end();

  // Twelve connections: the race below holds ten transactions open at once.
  appPool = new Pool({ connectionString: testDb.appNoRlsUrl, max: 12 });
  appPool.on('error', () => undefined);
  db = drizzle({ client: appPool });
}, 180_000);

afterAll(async () => {
  await appPool?.end();
  await testDb?.drop();
});

describe('openItem', () => {
  it('replays per source: same id, created false, even with 100 vs 100.00', async () => {
    const w = await newWorld();
    const input = receivable(w.customer, 'debit', '100');
    const first = await inTx(w, (tx) => ledger.openItem(tx, w.scope, actor, input));
    const replay = await inTx(w, (tx) =>
      ledger.openItem(tx, w.scope, actor, {
        ...input,
        amount: '100.00',
        accountingDate: '2026-04-01',
      }),
    );
    expect(first.created).toBe(true);
    expect(replay.created).toBe(false);
    expect(replay.item.id).toBe(first.item.id);
    expect(first.item.createdBy).toBeNull();
    expect(await openAmount(w, first.item.id)).toBe('100.00');
  });

  it('refuses a replay with a different amount or party (OPEN_ITEM_CONFLICT)', async () => {
    const w = await newWorld();
    const input = receivable(w.customer, 'debit', '100.00');
    await open(w, input);
    expect(
      await codeOf(
        inTx(w, (tx) =>
          ledger.openItem(tx, w.scope, actor, {
            ...input,
            amount: '99.99',
            amountNpr: '99.99',
            accountingDate: '2026-04-01',
          }),
        ),
      ),
    ).toBe('OPEN_ITEM_CONFLICT');
    expect(
      await codeOf(
        inTx(w, (tx) =>
          ledger.openItem(tx, w.scope, actor, {
            ...input,
            partyId: w.otherCustomer,
            accountingDate: '2026-04-01',
          }),
        ),
      ),
    ).toBe('OPEN_ITEM_CONFLICT');
  });

  it('puts a payable item on the vendor column', async () => {
    const w = await newWorld();
    const { item } = await inTx(w, (tx) =>
      ledger.openItem(tx, w.scope, actor, {
        ...receivable(w.vendor, 'credit', '50.00'),
        side: 'payable',
        sourceType: 'vendor_bill',
        accountingDate: '2026-04-01',
      }),
    );
    expect(item.vendorPartyId).toBe(w.vendor);
    expect(item.customerPartyId).toBeNull();
  });

  it('accepts only opening receivables and payables on the day before the books start', async () => {
    const w = await newWorld();
    const { userId } = await periods(w, ['open', 'open']);
    await books(w, 'trial', '2026-07-17', userId);

    const receivableInput = receivable(w.customer, 'debit', '100.00', {
      sourceType: 'opening_receivable',
      accountingDate: '2026-07-16',
      documentDate: '2026-06-01',
    });
    const payableInput: OpenItemInput = {
      ...receivable(w.vendor, 'credit', '50.00', {
        sourceType: 'opening_payable',
        accountingDate: '2026-07-16',
        documentDate: '2026-06-01',
      }),
      side: 'payable',
    };
    expect(await open(w, receivableInput)).toBeTruthy();
    expect(await open(w, payableInput)).toBeTruthy();

    expect(
      await codeOf(
        inTx(w, (tx) =>
          ledger.openItem(tx, w.scope, actor, {
            ...receivable(w.customer, 'debit', '75.00', {
              accountingDate: '2026-07-16',
              documentDate: '2026-06-01',
            }),
          }),
        ),
      ),
    ).toBe('period_not_set_up');
  });
});

describe('recordEvent', () => {
  it('replays per (source, event): same row, original payload kept', async () => {
    const w = await newWorld();
    const sourceId = randomUUID();
    const first = await inTx(w, (tx) =>
      ledger.recordEvent(tx, w.scope, actor, {
        sourceType: 'tax_invoice',
        sourceId,
        event: 'invoice_issued',
        payload: { total: '100.00' },
        accountingDate: '2026-11-09',
      }),
    );
    const replay = await inTx(w, (tx) =>
      ledger.recordEvent(tx, w.scope, actor, {
        sourceType: 'tax_invoice',
        sourceId,
        event: 'invoice_issued',
        payload: { total: '999.00' },
        accountingDate: '2026-11-09',
      }),
    );
    expect(first.created).toBe(true);
    expect(replay.created).toBe(false);
    expect(replay.event.id).toBe(first.event.id);
    expect(replay.event.payload).toEqual({ total: '100.00' });
    expect(replay.accountingDate).toBe('2026-11-09');
  });
});

describe('allocate and reverseAllocation', () => {
  it('freezes consumption for one payment across invoices and multiple payments against one bill', async () => {
    const w = await newWorld();
    const invoices = [
      await open(w, receivable(w.customer, 'debit', '40.00')),
      await open(w, receivable(w.customer, 'debit', '60.00')),
    ];
    const payment = await open(w, receivable(w.customer, 'credit', '100.00'));
    const splitAllocations: { id: string }[] = [];
    for (const [debitItemId, amount] of invoices.map(
      (id, index) => [id, index === 0 ? '40.00' : '60.00'] as const,
    )) {
      splitAllocations.push(
        await inTx(w, (tx) =>
          ledger.allocate(tx, w.scope, actor, {
            debitItemId,
            creditItemId: payment,
            amount,
            accountingDate: '2026-11-09',
          }),
        ),
      );
    }

    const bill = await open(w, receivable(w.customer, 'debit', '100.00'));
    const payments = [
      await open(w, receivable(w.customer, 'credit', '45.00')),
      await open(w, receivable(w.customer, 'credit', '55.00')),
    ];
    const billAllocations: { id: string }[] = [];
    for (const [creditItemId, amount] of payments.map(
      (id, index) => [id, index === 0 ? '45.00' : '55.00'] as const,
    )) {
      billAllocations.push(
        await inTx(w, (tx) =>
          ledger.allocate(tx, w.scope, actor, {
            debitItemId: bill,
            creditItemId,
            amount,
            accountingDate: '2026-11-09',
          }),
        ),
      );
    }

    const eventRows = await inTx(w, (tx) =>
      tx
        .select()
        .from(postingEvents)
        .where(
          and(
            eq(postingEvents.tenantId, w.scope.tenantId),
            eq(postingEvents.sourceType, 'allocation'),
            inArray(
              postingEvents.sourceId,
              [...splitAllocations, ...billAllocations].map((allocation) => allocation.id),
            ),
          ),
        ),
    );
    expect(eventRows).toHaveLength(4);
    for (const event of eventRows) {
      const payload = event.payload as {
        consumption: { v: number; debitNpr: string; creditNpr: string; unresolved?: string };
      };
      expect(payload.consumption.v).toBe(1);
      expect(typeof payload.consumption.debitNpr).toBe('string');
      expect(typeof payload.consumption.creditNpr).toBe('string');
      expect(payload.consumption.unresolved).toBeUndefined();
    }
  });

  it('allows zero NPR remaining while the document currency amount remains positive', async () => {
    const w = await newWorld();
    const foreign = (direction: 'debit' | 'credit') =>
      receivable(w.customer, direction, '0.02', {
        currency: 'USD',
        amountNpr: '0.01',
        fxRate: '0.600000',
        fxSource: 'harness',
        fxDate: '2026-11-09',
      });
    const debit = await open(w, foreign('debit'));
    const credit = await open(w, foreign('credit'));
    await inTx(w, (tx) =>
      ledger.allocate(tx, w.scope, actor, {
        debitItemId: debit,
        creditItemId: credit,
        amount: '0.01',
        accountingDate: '2026-11-09',
      }),
    );
    const second = await inTx(w, (tx) =>
      ledger.allocate(tx, w.scope, actor, {
        debitItemId: debit,
        creditItemId: credit,
        amount: '0.01',
        accountingDate: '2026-11-09',
      }),
    );
    const [event] = await inTx(w, (tx) =>
      tx
        .select()
        .from(postingEvents)
        .where(
          and(
            eq(postingEvents.tenantId, w.scope.tenantId),
            eq(postingEvents.sourceId, second.id),
            eq(postingEvents.event, 'allocation'),
          ),
        ),
    );
    expect(event?.payload).toHaveProperty('consumption', {
      v: 1,
      debitNpr: '0.00',
      creditNpr: '0.00',
    });

    const reversal = await inTx(w, (tx) =>
      ledger.reverseAllocation(tx, w.scope, actor, {
        allocationId: second.id,
        reason: 'reopen the zero-NPR split',
        accountingDate: '2026-11-09',
      }),
    );
    const reallocated = await inTx(w, (tx) =>
      ledger.allocate(tx, w.scope, actor, {
        debitItemId: debit,
        creditItemId: credit,
        amount: '0.01',
        accountingDate: '2026-11-09',
      }),
    );
    const [reallocatedEvent] = await inTx(w, (tx) =>
      tx
        .select()
        .from(postingEvents)
        .where(
          and(
            eq(postingEvents.tenantId, w.scope.tenantId),
            eq(postingEvents.sourceId, reallocated.id),
            eq(postingEvents.event, 'allocation'),
          ),
        ),
    );
    expect(reversal.created).toBe(true);
    expect(reallocatedEvent?.payload).toHaveProperty('consumption', {
      v: 1,
      debitNpr: '0.00',
      creditNpr: '0.00',
    });
  });

  it('freezes split NPR takes in write order and reverses the exact stored pair', async () => {
    const w = await newWorld();
    const debit = await open(
      w,
      receivable(w.customer, 'debit', '0.02', {
        currency: 'USD',
        amountNpr: '2.67',
        fxRate: '133.470000',
        fxSource: 'harness',
        fxDate: '2026-11-09',
      }),
    );
    const credit = await open(
      w,
      receivable(w.customer, 'credit', '0.02', {
        currency: 'USD',
        amountNpr: '2.67',
        fxRate: '133.470000',
        fxSource: 'harness',
        fxDate: '2026-11-09',
      }),
    );
    const first = await inTx(w, (tx) =>
      ledger.allocate(tx, w.scope, actor, {
        debitItemId: debit,
        creditItemId: credit,
        amount: '0.01',
        accountingDate: '2026-11-09',
      }),
    );
    const second = await inTx(w, (tx) =>
      ledger.allocate(tx, w.scope, actor, {
        debitItemId: debit,
        creditItemId: credit,
        amount: '0.01',
        accountingDate: '2026-11-09',
      }),
    );
    const eventRows = await inTx(w, (tx) =>
      tx
        .select()
        .from(postingEvents)
        .where(
          and(
            eq(postingEvents.tenantId, w.scope.tenantId),
            eq(postingEvents.sourceType, 'allocation'),
            inArray(postingEvents.sourceId, [first.id, second.id]),
          ),
        ),
    );
    const firstEvent = eventRows.find((row) => row.sourceId === first.id);
    const secondEvent = eventRows.find((row) => row.sourceId === second.id);
    expect(firstEvent?.payload).toHaveProperty('consumption', {
      v: 1,
      debitNpr: '1.33',
      creditNpr: '1.33',
    });
    expect(secondEvent?.payload).toHaveProperty('consumption', {
      v: 1,
      debitNpr: '1.34',
      creditNpr: '1.34',
    });

    const reversed = await inTx(w, (tx) =>
      ledger.reverseAllocation(tx, w.scope, actor, {
        allocationId: second.id,
        reason: 'undo second split',
        accountingDate: '2026-11-09',
      }),
    );
    const reversalEvent = await inTx(w, (tx) =>
      tx
        .select()
        .from(postingEvents)
        .where(
          and(
            eq(postingEvents.tenantId, w.scope.tenantId),
            eq(postingEvents.sourceId, reversed.allocation.id),
            eq(postingEvents.event, 'allocation_reversed'),
          ),
        ),
    );
    expect(reversalEvent[0]?.payload).toHaveProperty('consumption', {
      v: 1,
      debitNpr: '-1.34',
      creditNpr: '-1.34',
    });
  });

  it('allocates, records the event, and a reversal restores the open amounts once', async () => {
    const w = await newWorld();
    const debit = await open(w, receivable(w.customer, 'debit', '100.00'));
    const credit = await open(w, receivable(w.customer, 'credit', '40.00'));

    const allocation = await inTx(w, (tx) =>
      ledger.allocate(tx, w.scope, actor, {
        debitItemId: debit,
        creditItemId: credit,
        amount: '40',
        accountingDate: '2026-11-09',
      }),
    );
    expect(allocation.amount).toBe('40.00');
    expect(await openAmount(w, debit)).toBe('60.00');
    expect(await openAmount(w, credit)).toBe('0.00');

    const reversal = await inTx(w, (tx) =>
      ledger.reverseAllocation(tx, w.scope, actor, {
        allocationId: allocation.id,
        reason: 'wrong invoice',
        accountingDate: '2026-11-09',
      }),
    );
    expect(reversal.created).toBe(true);
    expect(reversal.allocation.amount).toBe('-40.00');
    expect(reversal.allocation.reversesAllocationId).toBe(allocation.id);
    expect(await openAmount(w, debit)).toBe('100.00');
    expect(await openAmount(w, credit)).toBe('40.00');

    const replay = await inTx(w, (tx) =>
      ledger.reverseAllocation(tx, w.scope, actor, {
        allocationId: allocation.id,
        reason: 'again',
        accountingDate: '2026-11-09',
      }),
    );
    expect(replay.created).toBe(false);
    expect(replay.allocation.id).toBe(reversal.allocation.id);
    expect(await openAmount(w, debit)).toBe('100.00');

    const events = await db
      .select({ event: postingEvents.event, sourceId: postingEvents.sourceId })
      .from(postingEvents)
      .where(
        and(
          eq(postingEvents.tenantId, w.scope.tenantId),
          eq(postingEvents.sourceType, 'allocation'),
        ),
      );
    expect(events).toHaveLength(2);
    expect(events).toEqual(
      expect.arrayContaining([
        { event: 'allocation', sourceId: allocation.id },
        { event: 'allocation_reversed', sourceId: reversal.allocation.id },
      ]),
    );
  });

  it('omits consumption when reversing a legacy allocation event without a snapshot', async () => {
    const w = await newWorld();
    const debit = await open(w, receivable(w.customer, 'debit', '10.00'));
    const credit = await open(w, receivable(w.customer, 'credit', '10.00'));
    const original = await legacyAllocation(w, debit, credit, '10.00');
    await inTx(w, (tx) =>
      ledger.recordEvent(tx, w.scope, actor, {
        sourceType: 'allocation',
        sourceId: original.id,
        event: 'allocation',
        accountingDate: '2026-11-09',
        payload: {
          debitItemId: debit,
          creditItemId: credit,
          amount: '10.00',
          currency: 'NPR',
        },
      }),
    );
    const { allocation: reversal } = await inTx(w, (tx) =>
      ledger.reverseAllocation(tx, w.scope, actor, {
        allocationId: original.id,
        reason: 'legacy event not recorded',
        accountingDate: '2026-11-09',
      }),
    );
    const [event] = await inTx(w, (tx) =>
      tx
        .select()
        .from(postingEvents)
        .where(
          and(
            eq(postingEvents.tenantId, w.scope.tenantId),
            eq(postingEvents.sourceId, reversal.id),
            eq(postingEvents.event, 'allocation_reversed'),
          ),
        ),
    );
    if (!event) throw new Error('legacy reversal event was not recorded');
    const payload = event.payload;
    expect(!('consumption' in payload)).toBe(true);
  });

  it('fails closed on unsnapshotted prior history and malformed parent consumption', async () => {
    const w = await newWorld();
    const debit = await open(w, receivable(w.customer, 'debit', '20.00'));
    const oldCredit = await open(w, receivable(w.customer, 'credit', '5.00'));
    await legacyAllocation(w, debit, oldCredit, '5.00');
    const nextCredit = await open(w, receivable(w.customer, 'credit', '5.00'));
    const next = await inTx(w, (tx) =>
      ledger.allocate(tx, w.scope, actor, {
        debitItemId: debit,
        creditItemId: nextCredit,
        amount: '5.00',
        accountingDate: '2026-11-09',
      }),
    );
    const [nextEvent] = await inTx(w, (tx) =>
      tx
        .select()
        .from(postingEvents)
        .where(
          and(
            eq(postingEvents.tenantId, w.scope.tenantId),
            eq(postingEvents.sourceId, next.id),
            eq(postingEvents.event, 'allocation'),
          ),
        ),
    );
    expect(nextEvent?.payload).toMatchObject({
      consumption: { v: 1, unresolved: 'legacy_order_unproven' },
    });

    const malformedDebit = await open(w, receivable(w.customer, 'debit', '10.00'));
    const malformedCredit = await open(w, receivable(w.customer, 'credit', '10.00'));
    const malformedParent = await legacyAllocation(w, malformedDebit, malformedCredit, '10.00');
    await inTx(w, (tx) =>
      ledger.recordEvent(tx, w.scope, actor, {
        sourceType: 'allocation',
        sourceId: malformedParent.id,
        event: 'allocation',
        accountingDate: '2026-11-09',
        payload: {
          debitItemId: malformedDebit,
          creditItemId: malformedCredit,
          amount: '10.00',
          currency: 'NPR',
          consumption: { v: 1, debitNpr: '-10.00', creditNpr: '-10.00' },
        },
      }),
    );
    const { allocation: malformedReversal } = await inTx(w, (tx) =>
      ledger.reverseAllocation(tx, w.scope, actor, {
        allocationId: malformedParent.id,
        reason: 'parent consumption has the wrong sign',
        accountingDate: '2026-11-09',
      }),
    );
    const [reversalEvent] = await inTx(w, (tx) =>
      tx
        .select()
        .from(postingEvents)
        .where(
          and(
            eq(postingEvents.tenantId, w.scope.tenantId),
            eq(postingEvents.sourceId, malformedReversal.id),
            eq(postingEvents.event, 'allocation_reversed'),
          ),
        ),
    );
    expect(reversalEvent?.payload).toMatchObject({
      consumption: { v: 1, unresolved: 'legacy_order_unproven' },
    });
  });

  it('rejects a positive-sign snapshot on a reversal when resolving later allocations', async () => {
    const w = await newWorld();
    const debit = await open(w, receivable(w.customer, 'debit', '20.00'));
    const originalCredit = await open(w, receivable(w.customer, 'credit', '10.00'));
    const parent = await legacyAllocation(w, debit, originalCredit, '10.00');
    await inTx(w, (tx) =>
      ledger.recordEvent(tx, w.scope, actor, {
        sourceType: 'allocation',
        sourceId: parent.id,
        event: 'allocation',
        accountingDate: '2026-11-09',
        payload: {
          debitItemId: debit,
          creditItemId: originalCredit,
          amount: '10.00',
          currency: 'NPR',
          consumption: { v: 1, debitNpr: '10.00', creditNpr: '10.00' },
        },
      }),
    );
    const [reversal] = await inTx(w, (tx) =>
      tx
        .insert(openItemAllocations)
        .values({
          tenantId: w.scope.tenantId,
          organizationId: w.scope.organizationId,
          debitItemId: debit,
          creditItemId: originalCredit,
          amount: '-10.00',
          reversesAllocationId: parent.id,
          reason: 'fixture with invalid positive reversal consumption',
        })
        .returning(),
    );
    if (!reversal) throw new Error('reversal fixture insert returned no row');
    await inTx(w, (tx) =>
      ledger.recordEvent(tx, w.scope, actor, {
        sourceType: 'allocation',
        sourceId: reversal.id,
        event: 'allocation_reversed',
        accountingDate: '2026-11-09',
        payload: {
          reversesAllocationId: parent.id,
          debitItemId: debit,
          creditItemId: originalCredit,
          amount: '-10.00',
          consumption: { v: 1, debitNpr: '10.00', creditNpr: '10.00' },
        },
      }),
    );

    const nextCredit = await open(w, receivable(w.customer, 'credit', '5.00'));
    const next = await inTx(w, (tx) =>
      ledger.allocate(tx, w.scope, actor, {
        debitItemId: debit,
        creditItemId: nextCredit,
        amount: '5.00',
        accountingDate: '2026-11-09',
      }),
    );
    const [event] = await inTx(w, (tx) =>
      tx
        .select()
        .from(postingEvents)
        .where(
          and(
            eq(postingEvents.tenantId, w.scope.tenantId),
            eq(postingEvents.sourceId, next.id),
            eq(postingEvents.event, 'allocation'),
          ),
        ),
    );
    expect(event?.payload).toMatchObject({
      consumption: { v: 1, unresolved: 'legacy_order_unproven' },
    });
  });

  it('refuses a reversal without a reason and the reversal of a reversal', async () => {
    const w = await newWorld();
    const debit = await open(w, receivable(w.customer, 'debit', '10.00'));
    const credit = await open(w, receivable(w.customer, 'credit', '10.00'));
    const allocation = await inTx(w, (tx) =>
      ledger.allocate(tx, w.scope, actor, {
        debitItemId: debit,
        creditItemId: credit,
        amount: '10',
        accountingDate: '2026-11-09',
      }),
    );
    expect(
      await codeOf(
        inTx(w, (tx) =>
          ledger.reverseAllocation(tx, w.scope, actor, {
            allocationId: allocation.id,
            reason: ' ',
            accountingDate: '2026-11-09',
          }),
        ),
      ),
    ).toBe('REASON_REQUIRED');
    const { allocation: reversal } = await inTx(w, (tx) =>
      ledger.reverseAllocation(tx, w.scope, actor, {
        allocationId: allocation.id,
        reason: 'oops',
        accountingDate: '2026-11-09',
      }),
    );
    expect(
      await codeOf(
        inTx(w, (tx) =>
          ledger.reverseAllocation(tx, w.scope, actor, {
            allocationId: reversal.id,
            reason: 'undo',
            accountingDate: '2026-11-09',
          }),
        ),
      ),
    ).toBe('ALLOCATION_NOT_REVERSIBLE');
  });

  it('refuses more than the open amount (OVER_ALLOCATION) and a bad amount', async () => {
    const w = await newWorld();
    const debit = await open(w, receivable(w.customer, 'debit', '100.00'));
    const credit = await open(w, receivable(w.customer, 'credit', '150.00'));
    const allocate = (amount: string) =>
      inTx(w, (tx) =>
        ledger.allocate(tx, w.scope, actor, {
          debitItemId: debit,
          creditItemId: credit,
          amount,
          accountingDate: '2026-04-01',
        }),
      );
    expect(await codeOf(allocate('100.01'))).toBe('OVER_ALLOCATION');
    expect(await codeOf(allocate('0'))).toBe('INVALID_AMOUNT');
    expect(await codeOf(allocate('1.001'))).toBe('INVALID_AMOUNT');
    expect(await codeOf(allocate('100.00'))).toBe('resolved');
    expect(await codeOf(allocate('0.01'))).toBe('OVER_ALLOCATION');
  });

  it('refuses mismatched side, party, currency and direction (MISMATCHED_ITEMS)', async () => {
    const w = await newWorld();
    const debit = await open(w, receivable(w.customer, 'debit', '100.00'));
    const otherParty = await open(w, receivable(w.otherCustomer, 'credit', '10.00'));
    const usd = await open(
      w,
      receivable(w.customer, 'credit', '10.00', {
        currency: 'USD',
        amountNpr: '1335.00',
        fxRate: '133.5',
        fxSource: 'NRB',
        fxDate: '2026-11-09',
      }),
    );
    const payable = await open(w, {
      ...receivable(w.vendor, 'credit', '10.00'),
      side: 'payable',
      sourceType: 'vendor_bill',
    });
    const secondDebit = await open(w, receivable(w.customer, 'debit', '10.00'));
    for (const creditItemId of [otherParty, usd, payable, secondDebit]) {
      expect(
        await codeOf(
          inTx(w, (tx) =>
            ledger.allocate(tx, w.scope, actor, {
              debitItemId: debit,
              creditItemId,
              amount: '1',
              accountingDate: '2026-04-01',
            }),
          ),
        ),
      ).toBe('MISMATCHED_ITEMS');
    }
    expect(await openAmount(w, debit)).toBe('100.00');
  });

  it('runs 10 parallel allocations of 30% against one item: 3 win, 7 get OVER_ALLOCATION, never over', async () => {
    const w = await newWorld();
    const debit = await open(w, receivable(w.customer, 'debit', '100.00'));
    const credits: string[] = [];
    for (let i = 0; i < 10; i += 1)
      credits.push(await open(w, receivable(w.customer, 'credit', '30.00')));

    const results = await Promise.all(
      credits.map((creditItemId) =>
        codeOf(
          inTx(w, (tx) =>
            ledger.allocate(tx, w.scope, actor, {
              debitItemId: debit,
              creditItemId,
              amount: '30.00',
              accountingDate: '2026-04-01',
            }),
          ),
        ),
      ),
    );
    expect(results.filter((code) => code === 'resolved')).toHaveLength(3);
    expect(results.filter((code) => code === 'OVER_ALLOCATION')).toHaveLength(7);
    expect(await openAmount(w, debit)).toBe('10.00');
  });
});

describe('openAmounts and lockForMoneyCommand', () => {
  it('leaves an unknown id out instead of reporting 0', async () => {
    const w = await newWorld();
    const debit = await open(w, receivable(w.customer, 'debit', '5.00'));
    const unknown = randomUUID();
    const amounts = await inTx(w, (tx) => ledger.openAmounts(tx, w.scope, [debit, unknown]));
    expect([...amounts]).toEqual([[debit, '5.00']]);
  });

  it('locks open items in ascending id order, reports what exists, and refuses a step out of order', async () => {
    const w = await newWorld();
    const a = await open(w, receivable(w.customer, 'debit', '5.00'));
    const b = await open(w, receivable(w.customer, 'credit', '5.00'));
    const unknown = randomUUID();
    const locked = await inTx(w, (tx) =>
      ledger.lockForMoneyCommand(tx, w.scope, [{ rank: 'open_item', ids: [b, unknown, a] }]),
    );
    expect(locked.open_item).toEqual([a, b].sort());
    await expect(
      inTx(w, (tx) =>
        ledger.lockForMoneyCommand(tx, w.scope, [
          { rank: 'open_item', ids: [a] },
          { rank: 'invoice', ids: [b], table: postingEvents },
        ]),
      ),
    ).rejects.toBeInstanceOf(LockOrderError);
  });
});

/** A valid v2 event of Finance's employee payout type; override any field. */
function v2(over: Partial<PostingEventV2> = {}): PostingEventV2 {
  return {
    eventType: 'finance.employee_payout.confirmed',
    sourceType: 'employee_payout',
    sourceId: randomUUID(),
    accountingDate: '2026-11-09',
    documentDate: '2026-11-09',
    currency: 'NPR',
    fxRate: '1',
    components: [{ key: 'reimbursement', amount: '1500.00', amountNpr: '1500.00' }],
    ...over,
  };
}

async function record(w: World, event: PostingEventV2, options?: PeriodGuardOptions) {
  return inTx(w, (tx) => ledger.recordPosting(tx, w.scope, actor, event, options));
}

describe('recordPosting', () => {
  it('stores a v2 event once and replays it', async () => {
    const w = await newWorld();
    const e = v2();
    const first = await record(w, e);
    expect(first.created).toBe(true);
    expect(first.event.schemaVersion).toBe(2);
    expect(first.event.accountingDate).toBe('2026-11-09');
    expect(first.event.payload).toEqual(e);
    expect(first.event.event).toBe('finance.employee_payout.confirmed');
    const replay = await record(w, e);
    expect(replay.created).toBe(false);
    expect(replay.event.id).toBe(first.event.id);
  });

  it('refuses what the registry refuses before writing anything', async () => {
    const w = await newWorld();
    expect(await codeOf(record(w, v2({ eventType: 'nothing.here' })))).toBe(
      'posting_event_unknown',
    );
    expect(await codeOf(record(w, v2({ currency: 'NPR', fxRate: '2' })))).toBe(
      'posting_fx_invalid',
    );
    await expect(
      record(w, v2({ components: [{ key: 'reimbursement', amount: '0', amountNpr: '0' }] })),
    ).rejects.toBeInstanceOf(BadRequestException);
    const rows = await inTx(w, (tx) =>
      tx.select().from(postingEvents).where(eq(postingEvents.tenantId, w.scope.tenantId)),
    );
    expect(rows).toEqual([]);
  });

  it('records a reversal once and refuses a second reversal of the same event', async () => {
    const w = await newWorld();
    const original = v2();
    const stored = await record(w, original);
    const reverses = {
      sourceType: 'employee_payout',
      sourceId: original.sourceId,
      eventType: 'finance.employee_payout.confirmed',
    };
    const a = v2({
      eventType: 'finance.employee_payout.reversed',
      sourceId: original.sourceId,
      components: [],
      reverses,
    });
    // R-70 A: a reversal of another type than the original's reversedBy is refused and leaves the slot free.
    const wrongType = v2({
      eventType: 'finance.employee_refund.reversed',
      sourceId: original.sourceId,
      components: [],
      reverses,
    });
    expect(await codeOf(record(w, wrongType))).toBe('posting_components_invalid');
    const first = await record(w, a);
    expect(first.created).toBe(true);
    expect(first.event.reversesEventId).toBe(stored.event.id);
    const replay = await record(w, a);
    expect(replay.created).toBe(false);
    expect(replay.event.id).toBe(first.event.id);
    // The same posting key that names an original of another reversal type is refused, not replayed.
    const changedOriginal = {
      ...a,
      reverses: { ...reverses, eventType: 'finance.employee_refund.confirmed' },
    };
    expect(await codeOf(record(w, changedOriginal))).toBe('posting_components_invalid');
    const second = v2({
      eventType: 'finance.employee_payout.reversed',
      sourceId: randomUUID(),
      components: [],
      reverses,
    });
    expect(await codeOf(record(w, second))).toBe('posting_already_reversed');
  });

  it('refuses a reversal of an event that does not exist', async () => {
    const w = await newWorld();
    const sourceId = randomUUID();
    const reversal = v2({
      eventType: 'finance.employee_payout.reversed',
      sourceId,
      components: [],
      reverses: {
        sourceType: 'employee_payout',
        sourceId: randomUUID(),
        eventType: 'finance.employee_payout.confirmed',
      },
    });
    expect(await codeOf(record(w, reversal))).toBe('posting_original_missing');
  });

  it('still writes the ten as-built events with recordEvent', async () => {
    const w = await newWorld();
    const result = await inTx(w, (tx) =>
      ledger.recordEvent(tx, w.scope, actor, {
        sourceType: 'tax_invoice',
        sourceId: randomUUID(),
        event: 'invoice_issued',
        accountingDate: '2026-04-01',
      }),
    );
    expect(result.created).toBe(true);
    expect(result.event.schemaVersion).toBe(1);
    expect(result.event.accountingDate).toBe('2026-04-01');
  });

  it('recordEvent stores the accounting date and returns it', async () => {
    const w = await newWorld();
    const result = await inTx(w, (tx) =>
      ledger.recordEvent(tx, w.scope, actor, {
        sourceType: 'tax_invoice',
        sourceId: randomUUID(),
        event: 'invoice_issued',
        accountingDate: '2026-04-02',
      }),
    );
    expect(result.created).toBe(true);
    expect(result.accountingDate).toBe('2026-04-02');
    expect(result.event.schemaVersion).toBe(1);
    expect(result.event.accountingDate).toBe('2026-04-02');
  });

  it('a replayed recordEvent returns the stored date without checking the period again', async () => {
    const w = await newWorld();
    const sourceId = randomUUID();
    const first = await inTx(w, (tx) =>
      ledger.recordEvent(tx, w.scope, actor, {
        sourceType: 'tax_invoice',
        sourceId,
        event: 'invoice_issued',
        accountingDate: '2026-07-20',
      }),
    );
    expect(first.created).toBe(true);
    await periods(w, ['hard_closed', 'hard_closed']);
    await policy(w, 'refuse');

    const replay = await inTx(w, (tx) =>
      ledger.recordEvent(tx, w.scope, actor, {
        sourceType: 'tax_invoice',
        sourceId,
        event: 'invoice_issued',
        accountingDate: '2026-07-20',
      }),
    );
    expect(replay.created).toBe(false);
    expect(replay.event.id).toBe(first.event.id);
    expect(replay.accountingDate).toBe('2026-07-20');
  });

  it('replays openItem and reverseAllocation in a closed period while refusing new allocations and reversals', async () => {
    const w = await newWorld();
    const { userId } = await periods(w, ['open', 'open']);
    await policy(w, 'refuse');
    const debitInput = receivable(w.customer, 'debit', '100.00', {
      documentDate: '2026-07-20',
      accountingDate: '2026-07-20',
    });
    const debit = await open(w, debitInput);
    const credit = await open(
      w,
      receivable(w.customer, 'credit', '100.00', {
        documentDate: '2026-07-20',
        accountingDate: '2026-07-20',
      }),
    );
    const credit2 = await open(
      w,
      receivable(w.customer, 'credit', '50.00', {
        documentDate: '2026-07-20',
        accountingDate: '2026-07-20',
      }),
    );
    const alloc1 = await inTx(w, (tx) =>
      ledger.allocate(tx, w.scope, actor, {
        debitItemId: debit,
        creditItemId: credit,
        amount: '40.00',
        accountingDate: '2026-07-20',
      }),
    );
    const alloc2 = await inTx(w, (tx) =>
      ledger.allocate(tx, w.scope, actor, {
        debitItemId: debit,
        creditItemId: credit2,
        amount: '10.00',
        accountingDate: '2026-07-20',
      }),
    );
    const rev1 = await inTx(w, (tx) =>
      ledger.reverseAllocation(tx, w.scope, actor, {
        allocationId: alloc1.id,
        reason: 'before close',
        accountingDate: '2026-07-20',
      }),
    );

    // Hard close both periods with refuse policy.
    const closeAt = new Date();
    await inTx(w, (tx) =>
      tx
        .update(fiscalPeriods)
        .set({
          status: 'hard_closed',
          softClosedAt: closeAt,
          softClosedBy: userId,
          hardClosedAt: closeAt,
          hardClosedBy: userId,
        })
        .where(eq(fiscalPeriods.tenantId, w.scope.tenantId)),
    );

    // Matching openItem replay succeeds; mismatched replay still throws OPEN_ITEM_CONFLICT.
    const replayedOpen = await inTx(w, (tx) => ledger.openItem(tx, w.scope, actor, debitInput));
    expect(replayedOpen.created).toBe(false);
    expect(replayedOpen.item.id).toBe(debit);
    expect(
      await codeOf(
        inTx(w, (tx) =>
          ledger.openItem(tx, w.scope, actor, {
            ...debitInput,
            amount: '99.00',
            amountNpr: '99.00',
          }),
        ),
      ),
    ).toBe('OPEN_ITEM_CONFLICT');

    // Matching reverseAllocation replay succeeds.
    const replayedRev = await inTx(w, (tx) =>
      ledger.reverseAllocation(tx, w.scope, actor, {
        allocationId: alloc1.id,
        reason: 'retry after close',
        accountingDate: '2026-07-20',
      }),
    );
    expect(replayedRev.created).toBe(false);
    expect(replayedRev.allocation.id).toBe(rev1.allocation.id);

    // New allocate and new reverseAllocation are refused before inserting rows.
    expect(
      await codeOf(
        inTx(w, (tx) =>
          ledger.allocate(tx, w.scope, actor, {
            debitItemId: debit,
            creditItemId: credit2,
            amount: '20.00',
            accountingDate: '2026-07-20',
          }),
        ),
      ),
    ).toBe('PERIOD_CLOSED');
    expect(
      await codeOf(
        inTx(w, (tx) =>
          ledger.reverseAllocation(tx, w.scope, actor, {
            allocationId: alloc2.id,
            reason: 'after close',
            accountingDate: '2026-07-20',
          }),
        ),
      ),
    ).toBe('PERIOD_CLOSED');

    const rows = await inTx(w, (tx) =>
      tx
        .select()
        .from(openItemAllocations)
        .where(eq(openItemAllocations.tenantId, w.scope.tenantId)),
    );
    expect(rows).toHaveLength(3);
  });
});

/** A staff user, a fiscal year 2083/84 and its first two periods (Shrawan, Bhadra) with the given statuses. */
async function periods(
  w: World,
  statuses: [FiscalPeriodStatus, FiscalPeriodStatus],
): Promise<{ shrawanId: string; bhadraId: string; userId: string }> {
  const { userId } = await createStaffUser(appPool, {
    tenantId: w.scope.tenantId,
    organizationId: w.scope.organizationId,
    idpOrgId: w.idpOrgId,
  });
  const closing = (status: FiscalPeriodStatus) => ({
    status,
    ...(status === 'open' ? {} : { softClosedAt: new Date(), softClosedBy: userId }),
    ...(status === 'hard_closed' ? { hardClosedAt: new Date(), hardClosedBy: userId } : {}),
  });
  return inTx(w, async (tx) => {
    const [year] = await tx
      .insert(fiscalYears)
      .values({
        ...w.scope,
        label: '2083/84',
        startDate: '2026-07-17',
        endDate: '2027-07-16',
      })
      .returning({ id: fiscalYears.id });
    const fiscalYearId = year?.id ?? '';
    const [shrawan] = await tx
      .insert(fiscalPeriods)
      .values({
        ...w.scope,
        fiscalYearId,
        periodNo: 1,
        bsYear: 2083,
        bsMonth: 4,
        name: 'Shrawan 2083',
        startDate: '2026-07-17',
        endDate: '2026-08-16',
        ...closing(statuses[0]),
      })
      .returning({ id: fiscalPeriods.id });
    const [bhadra] = await tx
      .insert(fiscalPeriods)
      .values({
        ...w.scope,
        fiscalYearId,
        periodNo: 2,
        bsYear: 2083,
        bsMonth: 5,
        name: 'Bhadra 2083',
        startDate: '2026-08-17',
        endDate: '2026-09-16',
        ...closing(statuses[1]),
      })
      .returning({ id: fiscalPeriods.id });
    return { shrawanId: shrawan?.id ?? '', bhadraId: bhadra?.id ?? '', userId };
  });
}

/** The entity's gl_books row with this late-date policy. */
async function policy(w: World, p: 'refuse' | 'first_open_period'): Promise<void> {
  await inTx(w, (tx) => tx.insert(glBooks).values({ ...w.scope, lateDatePolicy: p }));
}

/** The LedgerError details a promise rejects with. */
async function detailsOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
    return 'resolved';
  } catch (error) {
    return error instanceof LedgerError ? error.details : `not a LedgerError: ${String(error)}`;
  }
}

describe('recordPosting and the period of its accounting date', () => {
  it('accepts any date when the entity has no periods', async () => {
    const w = await newWorld();
    const result = await record(w, v2({ accountingDate: '2020-01-01' }));
    expect(result.created).toBe(true);
    expect(result.accountingDate).toBe('2020-01-01');
  });

  it('accepts a date in an open period and moves a date in a closed period to the first open day', async () => {
    const w = await newWorld();
    await periods(w, ['hard_closed', 'open']);
    expect((await record(w, v2({ accountingDate: '2026-08-20' }))).accountingDate).toBe(
      '2026-08-20',
    );
    const moved = await record(w, v2({ accountingDate: '2026-07-20' }));
    expect(moved.created).toBe(true);
    expect(moved.accountingDate).toBe('2026-08-17');
    expect(moved.event.accountingDate).toBe('2026-08-17');
    expect(moved.event.payload.accountingDate).toBe('2026-07-20');
  });

  it('year end events are recorded in a hard-closed month without moving the date', async () => {
    const w = await newWorld();
    await periods(w, ['hard_closed', 'open']);
    await policy(w, 'first_open_period');
    const accountId = randomUUID();
    const yearEnd: PostingEventV2 = {
      eventType: 'finance.year.closed',
      sourceType: 'fiscal_year_close',
      sourceId: randomUUID(),
      accountingDate: '2026-08-16',
      documentDate: '2026-08-16',
      documentNumber: 'Year close 2083/84',
      currency: 'NPR',
      fxRate: '1',
      components: [
        {
          key: 'income_close',
          amount: '100.00',
          amountNpr: '100.00',
          link: { ownerType: 'gl_account', ownerId: accountId },
        },
      ],
    };
    const result = await record(w, yearEnd);
    expect(result.created).toBe(true);
    expect(result.accountingDate).toBe('2026-08-16');
    expect(result.event.accountingDate).toBe('2026-08-16');

    const manual = await record(
      w,
      v2({
        eventType: 'finance.manual_journal.posted',
        sourceType: 'manual_journal',
        accountingDate: '2026-07-20',
        documentDate: '2026-07-20',
        components: [
          {
            key: 'debit_line',
            amount: '100.00',
            amountNpr: '100.00',
            link: { ownerType: 'gl_account', ownerId: accountId },
          },
          {
            key: 'credit_line',
            amount: '100.00',
            amountNpr: '100.00',
            link: { ownerType: 'gl_account', ownerId: accountId },
          },
        ],
      }),
    );
    expect(manual.accountingDate).toBe('2026-08-17');
  });

  it('refuses a closed period under policy refuse, and when no period is open', async () => {
    const w1 = await newWorld();
    await periods(w1, ['soft_closed', 'open']);
    await policy(w1, 'refuse');
    const refused = record(w1, v2({ accountingDate: '2026-07-20' }));
    expect(await codeOf(refused)).toBe('PERIOD_CLOSED');
    expect(await detailsOf(refused)).toEqual({
      periodName: 'Shrawan 2083',
      accountingDate: '2026-07-20',
    });
    const w2 = await newWorld();
    await periods(w2, ['hard_closed', 'hard_closed']);
    expect(await codeOf(record(w2, v2({ accountingDate: '2026-07-20' })))).toBe('PERIOD_CLOSED');
  });

  it('replays a stored event after its period has closed', async () => {
    const w = await newWorld();
    const { shrawanId, bhadraId, userId } = await periods(w, ['open', 'open']);
    const e = v2({ accountingDate: '2026-07-20' });
    expect((await record(w, e)).created).toBe(true);
    await inTx(w, (tx) =>
      tx
        .update(fiscalPeriods)
        .set({
          status: 'hard_closed',
          softClosedAt: new Date(),
          softClosedBy: userId,
          hardClosedAt: new Date(),
          hardClosedBy: userId,
        })
        .where(inArray(fiscalPeriods.id, [shrawanId, bhadraId])),
    );
    const replay = await record(w, e);
    expect(replay.created).toBe(false);
    expect(replay.accountingDate).toBe('2026-07-20');
  });

  it.each(['none', 'setup', 'trial', 'live'] as const)(
    'refuses a date no period covers once the entity has a period, in every books state (%s)',
    async (state) => {
      const w = await newWorld();
      const { userId } = await periods(w, ['open', 'open']);
      if (state !== 'none') await books(w, state, '2026-07-17', userId);
      const e = v2({ accountingDate: '2026-09-17' });
      const refused = record(w, e);
      expect(await codeOf(refused)).toBe('period_not_set_up');
      expect(await detailsOf(refused)).toEqual({ accountingDate: '2026-09-17' });
      expect(await eventsOf(w, e.sourceId)).toEqual([]);
      expect((await record(w, v2({ accountingDate: '2026-08-20' }))).created).toBe(true);
    },
  );

  it('refuses a date before the books start unless it is an opening entry on the day before', async () => {
    const w = await newWorld();
    const { userId } = await periods(w, ['open', 'open']);
    await books(w, 'trial', '2026-07-17', userId);
    expect(await codeOf(record(w, v2({ accountingDate: '2026-07-16' })))).toBe('period_not_set_up');
    const opening = await record(w, v2({ accountingDate: '2026-07-16' }), { opening: true });
    expect(opening.created).toBe(true);
    expect(opening.accountingDate).toBe('2026-07-16');
    expect(await codeOf(record(w, v2({ accountingDate: '2026-07-15' }), { opening: true }))).toBe(
      'period_not_set_up',
    );
  });
});

/** The entity's gl_books row in `state`; live books also get an opener (gl_books_live_check). */
async function books(
  w: World,
  state: 'setup' | 'trial' | 'live',
  booksStartDate: string,
  userId: string,
): Promise<void> {
  await inTx(w, (tx) =>
    tx.insert(glBooks).values({
      ...w.scope,
      state,
      booksStartDate,
      ...(state === 'live' ? { openedAt: new Date(), openedBy: userId } : {}),
    }),
  );
}

/** The posting events of the world's tenant with this source id. */
async function eventsOf(w: World, sourceId: string) {
  return inTx(w, (tx) =>
    tx
      .select()
      .from(postingEvents)
      .where(
        and(eq(postingEvents.tenantId, w.scope.tenantId), eq(postingEvents.sourceId, sourceId)),
      ),
  );
}
