import { randomUUID } from 'node:crypto';

import { AS_BUILT_POSTING_EVENT_TYPES } from '@bos/contracts';
import {
  journalLines,
  journals,
  openItemAllocations,
  openItems,
  postingEvents,
  postingExceptions,
  scoped,
} from '@bos/db';
import { and, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { type DbTransaction, systemActor, withTx } from '../../../platform/db/tx';
import type { PostingEventRow } from '../../ledger/ledger.service';
import { AS_BUILT_TIE_OUT_LABELS } from './as-built-tie-outs';
import { createLoaderHarness, type LoaderHarness } from './test/harness';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 180_000 });

let h: LoaderHarness;

beforeAll(async () => {
  h = await createLoaderHarness(drizzle);
});

afterAll(async () => {
  await h?.stop();
});

const loadEvent = (scope: { tenantId: string; organizationId: string }, eventId: string) =>
  h.loadEvent(scope, eventId);

async function eventRow(
  scope: { tenantId: string; organizationId: string },
  eventId: string,
): Promise<PostingEventRow> {
  const [row] = await withTx(h.db, scope, systemActor('loaders-test'), (tx) =>
    tx
      .select()
      .from(postingEvents)
      .where(scoped(scope).where(postingEvents, eq(postingEvents.id, eventId))),
  );
  if (!row) throw new Error(`event ${eventId} not found`);
  return row;
}

describe('GlLoadersModule wiring', () => {
  it('W1 the module registers loaders for the ten as-built events and tie-outs T2 to T8', () => {
    for (const eventType of AS_BUILT_POSTING_EVENT_TYPES) {
      expect(h.loaders.loaderFor(eventType)).toBeDefined();
    }
    const checks = h.tieOutRegistry.checks();
    expect(checks.map((c) => c.key)).toEqual(['T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'T8']);
    expect(checks.map((c) => c.label)).toEqual([
      AS_BUILT_TIE_OUT_LABELS.T2,
      AS_BUILT_TIE_OUT_LABELS.T3,
      AS_BUILT_TIE_OUT_LABELS.T4,
      AS_BUILT_TIE_OUT_LABELS.T5,
      AS_BUILT_TIE_OUT_LABELS.T6,
      AS_BUILT_TIE_OUT_LABELS.T7,
      AS_BUILT_TIE_OUT_LABELS.T8,
    ]);
  });
});

describe('invoice and note loaders', () => {
  it('L1 an NPR invoice with goods and services lines gives three components', async () => {
    const w = await h.newWorld();
    const inv = await h.issueInvoice(w, {
      issueDate: '2026-11-10',
      lines: [
        { supplyKind: 'goods', taxable: '1000.00', vat: '130.00' },
        { supplyKind: 'service', taxable: '500.00', vat: '65.00' },
      ],
    });
    const loaded = await loadEvent(w.scope, inv.eventId);
    expect(loaded).not.toBeNull();
    expect(loaded).toMatchObject({
      eventType: 'invoice_issued',
      sourceType: 'tax_invoice',
      sourceId: inv.invoiceId,
      accountingDate: '2026-11-10',
      documentDate: '2026-11-10',
      currency: 'NPR',
      party: { kind: 'customer', id: w.customerId },
    });
    expect(
      loaded!.components.map((c) => ({
        key: c.key,
        amount: c.amount,
        amountNpr: c.amountNpr,
        dims: c.dims,
      })),
    ).toEqual([
      {
        key: 'goods_net',
        amount: '1000.00',
        amountNpr: '1000.00',
        dims: { openItemId: inv.openItemId },
      },
      {
        key: 'services_net',
        amount: '500.00',
        amountNpr: '500.00',
        dims: { openItemId: inv.openItemId },
      },
      { key: 'vat', amount: '195.00', amountNpr: '195.00', dims: { openItemId: inv.openItemId } },
    ]);
  });

  it('L2 a credit note uses its own frozen NPR', async () => {
    const w = await h.newWorld();
    const inv = await h.issueInvoice(w, {
      currency: 'USD',
      rate: '133.470000',
      issueDate: '2026-11-10',
      lines: [{ supplyKind: 'service', taxable: '100.00', vat: '13.00' }],
    });
    const cn = await h.issueCreditNote(w, inv.invoiceId, {
      issueDate: '2026-11-12',
      lines: [{ supplyKind: 'service', taxable: '50.00', vat: '6.50' }],
      amountNpr: '7541.00',
    });
    const loaded = await loadEvent(w.scope, cn.eventId);
    expect(loaded).not.toBeNull();
    expect(loaded!.eventType).toBe('credit_note_issued');
    const sumNpr = loaded!.components.reduce((sum, c) => sum + Number(c.amountNpr), 0);
    expect(sumNpr.toFixed(2)).toBe('7541.00');
  });
});

describe('receipt loaders', () => {
  it('L3 a receipt with TDS gives cash and tds_withheld without a link', async () => {
    const w = await h.newWorld();
    const pmt = await h.verifyPayment(w, {
      receivedOn: '2026-11-11',
      amount: '9850.00',
      tdsWithheld: '150.00',
    });
    const loaded = await loadEvent(w.scope, pmt.eventId);
    expect(loaded).not.toBeNull();
    expect(loaded).toMatchObject({
      eventType: 'payment_verified',
      sourceType: 'payment',
      sourceId: pmt.paymentId,
      accountingDate: '2026-11-11',
      documentDate: '2026-11-11',
    });
    expect(
      loaded!.components.map((c) => ({
        key: c.key,
        amount: c.amount,
        amountNpr: c.amountNpr,
        link: c.link,
        dims: c.dims,
      })),
    ).toEqual([
      {
        key: 'cash',
        amount: '9850.00',
        amountNpr: '9850.00',
        link: undefined,
        dims: { openItemId: pmt.openItemId },
      },
      {
        key: 'tds_withheld',
        amount: '150.00',
        amountNpr: '150.00',
        link: undefined,
        dims: { openItemId: pmt.openItemId, withholdingCodeId: w.withholdingCodeId },
      },
    ]);
  });

  it('L4 a receipt reversal names the receipt event it undoes', async () => {
    const w = await h.newWorld();
    const pmt = await h.verifyPayment(w, {
      receivedOn: '2026-11-11',
      amount: '500.00',
    });
    const rev = await h.reversePayment(w, pmt.paymentId, 'bounced');
    const loaded = await loadEvent(w.scope, rev.eventId);
    expect(loaded).not.toBeNull();
    expect(loaded).toMatchObject({
      eventType: 'payment_reversed',
      sourceType: 'payment',
      sourceId: pmt.paymentId,
      components: [],
      reverses: { sourceType: 'payment', sourceId: pmt.paymentId, eventType: 'payment_verified' },
    });
  });
});

describe('allocation loaders and legacy resolution', () => {
  it('L5 an allocation between a USD invoice and a receipt at another rate carries an exchange gain or loss', async () => {
    const w = await h.newWorld();
    const invGain = await h.issueInvoice(w, {
      currency: 'USD',
      rate: '133.500000',
      issueDate: '2026-11-10',
      lines: [{ supplyKind: 'service', taxable: '100.00', vat: '0.00' }],
    });
    const pmtGain = await h.verifyPayment(w, {
      currency: 'USD',
      rate: '134.000000',
      receivedOn: '2026-11-11',
      amount: '100.00',
    });
    const allocGain = await h.allocate(w, invGain.openItemId, pmtGain.openItemId, '100.00');
    const loadedGain = await loadEvent(w.scope, allocGain.eventId);
    expect(loadedGain).not.toBeNull();
    expect(
      loadedGain!.components.map((c) => ({ key: c.key, amount: c.amount, amountNpr: c.amountNpr })),
    ).toEqual([
      { key: 'ar_advance_applied', amount: '100.00', amountNpr: '13400.00' },
      { key: 'ar_settled', amount: '100.00', amountNpr: '13350.00' },
      { key: 'fx_gain', amount: '0.00', amountNpr: '50.00' },
    ]);

    const invLoss = await h.issueInvoice(w, {
      currency: 'USD',
      rate: '134.000000',
      issueDate: '2026-11-10',
      lines: [{ supplyKind: 'service', taxable: '100.00', vat: '0.00' }],
    });
    const pmtLoss = await h.verifyPayment(w, {
      currency: 'USD',
      rate: '133.500000',
      receivedOn: '2026-11-11',
      amount: '100.00',
    });
    const allocLoss = await h.allocate(w, invLoss.openItemId, pmtLoss.openItemId, '100.00');
    const loadedLoss = await loadEvent(w.scope, allocLoss.eventId);
    expect(loadedLoss).not.toBeNull();
    expect(
      loadedLoss!.components.map((c) => ({ key: c.key, amount: c.amount, amountNpr: c.amountNpr })),
    ).toEqual([
      { key: 'ar_advance_applied', amount: '100.00', amountNpr: '13350.00' },
      { key: 'ar_settled', amount: '100.00', amountNpr: '13400.00' },
      { key: 'fx_loss', amount: '0.00', amountNpr: '50.00' },
    ]);
  });

  it('L6 the offset allocation of a receipt reversal has no components', async () => {
    const w = await h.newWorld();
    const pmt = await h.verifyPayment(w, { receivedOn: '2026-11-11', amount: '500.00' });
    const rev = await h.reversePayment(w, pmt.paymentId, 'bounced');
    const [offsetEvent] = await withTx(h.db, w.scope, systemActor('test'), (tx) =>
      tx
        .select({ id: postingEvents.id })
        .from(postingEvents)
        .where(
          scoped(w.scope).where(
            postingEvents,
            and(
              eq(postingEvents.sourceType, 'allocation'),
              eq(postingEvents.sourceId, rev.offsetAllocationId),
              eq(postingEvents.event, 'allocation'),
            ),
          ),
        ),
    );
    const loaded = await loadEvent(w.scope, offsetEvent!.id);
    expect(loaded).not.toBeNull();
    expect(loaded!.components).toEqual([]);
    expect(loaded!.reverses).toBeUndefined();
  });

  it("L7 a credit note's allocation against its invoice is not an offset", async () => {
    const w = await h.newWorld();
    const inv = await h.issueInvoice(w, {
      issueDate: '2026-11-10',
      lines: [{ supplyKind: 'service', taxable: '500.00', vat: '0.00' }],
    });
    const cn = await h.issueCreditNote(w, inv.invoiceId, {
      issueDate: '2026-11-11',
      lines: [{ supplyKind: 'service', taxable: '200.00', vat: '0.00' }],
    });
    const [cnAlloc] = await withTx(h.db, w.scope, systemActor('test'), (tx) =>
      tx
        .select({ id: openItemAllocations.id })
        .from(openItemAllocations)
        .where(
          scoped(w.scope).where(
            openItemAllocations,
            eq(openItemAllocations.creditItemId, cn.openItemId),
          ),
        ),
    );
    const [allocEvent] = await withTx(h.db, w.scope, systemActor('test'), (tx) =>
      tx
        .select({ id: postingEvents.id })
        .from(postingEvents)
        .where(
          scoped(w.scope).where(
            postingEvents,
            and(
              eq(postingEvents.sourceType, 'allocation'),
              eq(postingEvents.sourceId, cnAlloc!.id),
            ),
          ),
        ),
    );
    const loaded = await loadEvent(w.scope, allocEvent!.id);
    expect(loaded).not.toBeNull();
    expect(loaded!.components.map((c) => c.key)).toEqual(['ar_advance_applied', 'ar_settled']);
  });

  it('L8 an allocation reversal names the allocation it undoes', async () => {
    const w = await h.newWorld();
    const inv = await h.issueInvoice(w, {
      issueDate: '2026-11-10',
      lines: [{ supplyKind: 'service', taxable: '500.00', vat: '0.00' }],
    });
    const pmt = await h.verifyPayment(w, { receivedOn: '2026-11-11', amount: '500.00' });
    const alloc = await h.allocate(w, inv.openItemId, pmt.openItemId, '500.00');
    const rev = await h.reversePayment(w, pmt.paymentId, 'wrong receipt');
    const [revEvent] = await withTx(h.db, w.scope, systemActor('test'), (tx) =>
      tx
        .select({ id: postingEvents.id })
        .from(postingEvents)
        .where(
          scoped(w.scope).where(
            postingEvents,
            and(
              eq(postingEvents.sourceType, 'allocation'),
              eq(postingEvents.sourceId, rev.reversalAllocationIds[0]!),
              eq(postingEvents.event, 'allocation_reversed'),
            ),
          ),
        ),
    );
    const loaded = await loadEvent(w.scope, revEvent!.id);
    expect(loaded).not.toBeNull();
    expect(loaded!.reverses).toEqual({
      sourceType: 'allocation',
      sourceId: alloc.allocationId,
      eventType: 'allocation',
    });
  });

  it('resolves exact USD 0.02 legacy split takes via audit order even in one transaction and reverses exact parent', async () => {
    const w = await h.newWorld();
    await h.seedBooks(w);
    const inv = await h.issueInvoice(w, {
      currency: 'USD',
      rate: '133.470000',
      issueDate: '2026-11-10',
      lines: [{ supplyKind: 'service', taxable: '0.02', vat: '0.00' }],
    });
    const pmt = await h.verifyPayment(w, {
      currency: 'USD',
      rate: '133.470000',
      receivedOn: '2026-11-10',
      amount: '0.02',
    });

    // Old writers omitted snapshots; audit chain seq preserves 1.33 then 1.34 when timestamps tie.
    const [a1, a2] = await withTx(h.db, w.scope, w.user, async (tx) => {
      const insertLegacy = async () => {
        const [allocation] = await tx
          .insert(openItemAllocations)
          .values({
            ...w.scope,
            debitItemId: inv.openItemId,
            creditItemId: pmt.openItemId,
            amount: '0.01',
            createdBy: w.user.id,
          })
          .returning();
        const [event] = await tx
          .insert(postingEvents)
          .values({
            ...w.scope,
            sourceType: 'allocation',
            sourceId: allocation!.id,
            event: 'allocation',
            payload: {
              debitItemId: inv.openItemId,
              creditItemId: pmt.openItemId,
              amount: '0.01',
              currency: 'USD',
            },
            createdBy: w.user.id,
            accountingDate: '2026-11-10',
          })
          .returning({ id: postingEvents.id });
        return { id: allocation!.id, eventId: event!.id };
      };
      return [await insertLegacy(), await insertLegacy()] as const;
    });
    const events = await withTx(h.db, w.scope, systemActor('test'), (tx) =>
      tx
        .select()
        .from(postingEvents)
        .where(scoped(w.scope).where(postingEvents, eq(postingEvents.sourceType, 'allocation'))),
    );
    const evt1 = events.find((e) => e.sourceId === a1.id)!;
    const evt2 = events.find((e) => e.sourceId === a2.id)!;

    // Reverse the second (1.34) allocation BEFORE either forward allocation is posted.
    const rev2 = await withTx(h.db, w.scope, w.user, (tx) =>
      h.ledger.reverseAllocation(tx, w.scope, w.user, {
        allocationId: a2.id,
        reason: 'undo 1.34 parent',
        accountingDate: '2026-11-10',
      }),
    );
    const [rev2Event] = await withTx(h.db, w.scope, systemActor('test'), (tx) =>
      tx
        .select()
        .from(postingEvents)
        .where(
          scoped(w.scope).where(
            postingEvents,
            and(
              eq(postingEvents.sourceType, 'allocation'),
              eq(postingEvents.sourceId, rev2.allocation.id),
              eq(postingEvents.event, 'allocation_reversed'),
            ),
          ),
        ),
    );

    // Deferred reversal sees a2 is resolvable and records waiting-parent SOURCE_MISSING.
    expect(await h.poster.postOne(w.scope, rev2Event!.id)).toBe('exception');
    const [waitingEx] = await withTx(h.db, w.scope, systemActor('test'), (tx) =>
      tx
        .select()
        .from(postingExceptions)
        .where(
          scoped(w.scope).where(
            postingExceptions,
            eq(postingExceptions.postingEventId, rev2Event!.id),
          ),
        ),
    );
    expect(waitingEx).toMatchObject({
      code: 'SOURCE_MISSING',
      detail: { eventType: 'allocation_reversed', originalEventId: evt2.id },
    });

    // Post invoice, receipt, and both allocations (with a2 loaded first to prove order invariance).
    expect(await h.poster.postOne(w.scope, inv.eventId)).toBe('posted');
    expect(await h.poster.postOne(w.scope, pmt.eventId)).toBe('posted');
    expect(await h.poster.postOne(w.scope, evt2.id)).toBe('posted');
    expect(await h.poster.postOne(w.scope, evt1.id)).toBe('posted');
    expect(await h.poster.postOne(w.scope, rev2Event!.id)).toBe('posted');

    const journalTakes = async (eventId: string) => {
      return withTx(h.db, w.scope, systemActor('test'), async (tx) => {
        const [j] = await tx
          .select()
          .from(journals)
          .where(scoped(w.scope).where(journals, eq(journals.postingEventId, eventId)));
        const lines = await tx
          .select()
          .from(journalLines)
          .where(scoped(w.scope).where(journalLines, eq(journalLines.journalId, j!.id)));
        return { journal: j!, lines };
      });
    };

    const j1 = await journalTakes(evt1.id);
    const j2 = await journalTakes(evt2.id);
    const jr2 = await journalTakes(rev2Event!.id);
    expect(j1.journal.totalNpr).toBe('1.33');
    expect(j2.journal.totalNpr).toBe('1.34');
    expect(jr2.journal.reversesJournalId).toBe(j2.journal.id);
    expect(jr2.journal.totalNpr).toBe('1.34');
  });

  it('rejects duplicate audit anchors, conflicting generations and version boundary on either item in real SQL', async () => {
    const w = await h.newWorld();
    await h.seedBooks(w);
    const invA = await h.issueInvoice(w, {
      currency: 'USD',
      rate: '133.470000',
      issueDate: '2026-11-10',
      lines: [{ supplyKind: 'service', taxable: '0.02', vat: '0.00' }],
    });
    const pmtY = await h.verifyPayment(w, {
      currency: 'USD',
      rate: '133.470000',
      receivedOn: '2026-11-10',
      amount: '0.01',
    });
    const pmtX = await h.verifyPayment(w, {
      currency: 'USD',
      rate: '133.470000',
      receivedOn: '2026-11-10',
      amount: '0.01',
    });

    // Versioned allocation A-Y lands first; late old-writer A-X arrives after it without a consumption key.
    const allocAY = await withTx(h.db, w.scope, w.user, async (tx) => {
      const [inserted] = await tx
        .insert(openItemAllocations)
        .values({
          ...w.scope,
          debitItemId: invA.openItemId,
          creditItemId: pmtY.openItemId,
          amount: '0.01',
          createdBy: w.user.id,
        })
        .returning();
      const [evt] = await tx
        .insert(postingEvents)
        .values({
          ...w.scope,
          sourceType: 'allocation',
          sourceId: inserted!.id,
          event: 'allocation',
          payload: {
            debitItemId: invA.openItemId,
            creditItemId: pmtY.openItemId,
            amount: '0.01',
            currency: 'USD',
            consumption: { v: 1, debitNpr: '1.33', creditNpr: '1.33' },
          },
          createdBy: w.user.id,
        })
        .returning({ id: postingEvents.id });
      return { allocationId: inserted!.id, eventId: evt!.id };
    });
    const insertLegacyAllocation = (debitItemId: string, creditItemId: string) =>
      withTx(h.db, w.scope, w.user, async (tx) => {
        const [inserted] = await tx
          .insert(openItemAllocations)
          .values({
            ...w.scope,
            debitItemId,
            creditItemId,
            amount: '0.01',
            createdBy: w.user.id,
          })
          .returning();
        const [event] = await tx
          .insert(postingEvents)
          .values({
            ...w.scope,
            sourceType: 'allocation',
            sourceId: inserted!.id,
            event: 'allocation',
            payload: { debitItemId, creditItemId, amount: '0.01', currency: 'USD' },
            createdBy: w.user.id,
            accountingDate: '2026-11-10',
          })
          .returning({ id: postingEvents.id });
        return { allocationId: inserted!.id, eventId: event!.id };
      });
    const allocAX = await insertLegacyAllocation(invA.openItemId, pmtX.openItemId);
    const revAX = await withTx(h.db, w.scope, w.user, (tx) =>
      h.ledger.reverseAllocation(tx, w.scope, w.user, {
        allocationId: allocAX.allocationId,
        reason: 'reverse mixed boundary',
        accountingDate: '2026-11-10',
      }),
    );
    const [revAXEvent] = await withTx(h.db, w.scope, systemActor('test'), (tx) =>
      tx
        .select({ id: postingEvents.id })
        .from(postingEvents)
        .where(
          scoped(w.scope).where(
            postingEvents,
            and(
              eq(postingEvents.sourceType, 'allocation'),
              eq(postingEvents.sourceId, revAX.allocation.id),
            ),
          ),
        ),
    );

    // Earlier valid snapshot A-Y still posts; late A-X and its reversal both block with mixed_version_history.
    expect(await h.poster.postOne(w.scope, invA.eventId)).toBe('posted');
    expect(await h.poster.postOne(w.scope, pmtY.eventId)).toBe('posted');
    expect(await h.poster.postOne(w.scope, allocAY.eventId)).toBe('posted');
    expect(await h.poster.postOne(w.scope, allocAX.eventId)).toBe('exception');
    expect(await h.poster.postOne(w.scope, revAXEvent!.id)).toBe('exception');

    // Also enforce boundary on the credit item (B-X versioned, then unsnapshotted C-X on previously untouched C).
    const invB = await h.issueInvoice(w, {
      currency: 'USD',
      rate: '133.470000',
      issueDate: '2026-11-10',
      lines: [{ supplyKind: 'service', taxable: '0.02', vat: '0.00' }],
    });
    const invC = await h.issueInvoice(w, {
      currency: 'USD',
      rate: '133.470000',
      issueDate: '2026-11-10',
      lines: [{ supplyKind: 'service', taxable: '0.02', vat: '0.00' }],
    });
    const pmtShared = await h.verifyPayment(w, {
      currency: 'USD',
      rate: '133.470000',
      receivedOn: '2026-11-10',
      amount: '0.02',
    });
    await withTx(h.db, w.scope, w.user, async (tx) => {
      const [inserted] = await tx
        .insert(openItemAllocations)
        .values({
          ...w.scope,
          debitItemId: invB.openItemId,
          creditItemId: pmtShared.openItemId,
          amount: '0.01',
          createdBy: w.user.id,
        })
        .returning();
      await tx.insert(postingEvents).values({
        ...w.scope,
        sourceType: 'allocation',
        sourceId: inserted!.id,
        event: 'allocation',
        payload: {
          debitItemId: invB.openItemId,
          creditItemId: pmtShared.openItemId,
          amount: '0.01',
          currency: 'USD',
          consumption: { v: 1, debitNpr: '1.33', creditNpr: '1.33' },
        },
        createdBy: w.user.id,
      });
    });
    const allocCX = await insertLegacyAllocation(invC.openItemId, pmtShared.openItemId);
    expect(await h.poster.postOne(w.scope, allocCX.eventId)).toBe('exception');
    const [exCX] = await withTx(h.db, w.scope, systemActor('test'), (tx) =>
      tx
        .select()
        .from(postingExceptions)
        .where(
          scoped(w.scope).where(
            postingExceptions,
            eq(postingExceptions.postingEventId, allocCX.eventId),
          ),
        ),
    );
    expect(exCX).toMatchObject({
      code: 'SOURCE_MISSING',
      detail: { cause: 'mixed_version_history', phase: 'preflight' },
    });

    const exAX = await withTx(h.db, w.scope, systemActor('test'), (tx) =>
      tx
        .select()
        .from(postingExceptions)
        .where(
          scoped(w.scope).where(
            postingExceptions,
            eq(postingExceptions.postingEventId, allocAX.eventId),
          ),
        ),
    );
    const exRevAX = await withTx(h.db, w.scope, systemActor('test'), (tx) =>
      tx
        .select()
        .from(postingExceptions)
        .where(
          scoped(w.scope).where(
            postingExceptions,
            eq(postingExceptions.postingEventId, revAXEvent!.id),
          ),
        ),
    );
    expect(exAX[0]).toMatchObject({
      code: 'SOURCE_MISSING',
      detail: { cause: 'mixed_version_history', phase: 'preflight' },
    });
    expect(exRevAX[0]).toMatchObject({
      code: 'SOURCE_MISSING',
      detail: { cause: 'mixed_version_history', phase: 'preflight' },
    });

    // Conflicting posted generations on an allocation refuse posting (never pick latest or sum).
    const inv3 = await h.issueInvoice(w, {
      currency: 'USD',
      rate: '133.470000',
      issueDate: '2026-11-10',
      lines: [{ supplyKind: 'service', taxable: '0.02', vat: '0.00' }],
    });
    const pmt3 = await h.verifyPayment(w, {
      currency: 'USD',
      rate: '133.470000',
      receivedOn: '2026-11-10',
      amount: '0.02',
    });
    const conflictAlloc = await h.allocate(w, inv3.openItemId, pmt3.openItemId, '0.01');
    expect(await h.poster.postOne(w.scope, conflictAlloc.eventId)).toBe('posted');
    await withTx(h.db, w.scope, w.user, async (tx) => {
      const [origJ] = await tx
        .select()
        .from(journals)
        .where(scoped(w.scope).where(journals, eq(journals.postingEventId, conflictAlloc.eventId)));
      const origLines = await tx
        .select()
        .from(journalLines)
        .where(scoped(w.scope).where(journalLines, eq(journalLines.journalId, origJ!.id)));
      const [gen2J] = await tx
        .insert(journals)
        .values({
          ...w.scope,
          generation: 2,
          postingEventId: origJ!.postingEventId,
          revision: 1,
          accountingDate: origJ!.accountingDate,
          documentDate: origJ!.documentDate,
          journalType: 'system',
          sourceType: 'allocation',
          sourceId: origJ!.sourceId,
          totalNpr: '1.34',
        })
        .returning({ id: journals.id });
      await tx.insert(journalLines).values(
        origLines.map((line) => ({
          ...w.scope,
          journalId: gen2J!.id,
          lineNo: line.lineNo,
          glAccountId: line.glAccountId,
          debitNpr: Number(line.debitNpr) > 0 ? '1.34' : '0.00',
          creditNpr: Number(line.creditNpr) > 0 ? '1.34' : '0.00',
          currency: line.currency,
          amount: line.amount,
          fxRate: line.fxRate,
          componentKey: line.componentKey,
          accountingDate: line.accountingDate,
          generation: 2,
          customerPartyId: line.customerPartyId,
          openItemId: line.openItemId,
        })),
      );
    });
    const conflictLoaded = await loadEvent(w.scope, conflictAlloc.eventId);
    expect(conflictLoaded).toMatchObject({
      sourceFailure: {
        ok: false,
        code: 'SOURCE_MISSING',
        detail: { cause: 'conflicting_postings', phase: 'preflight' },
      },
    });

    // Duplicate audit.search_events insert anchor -> limit-2 check rejects legacy_order_unproven.
    const w2 = await h.newWorld();
    await h.seedBooks(w2);
    const inv2 = await h.issueInvoice(w2, {
      currency: 'USD',
      rate: '133.470000',
      issueDate: '2026-11-10',
      lines: [{ supplyKind: 'service', taxable: '0.02', vat: '0.00' }],
    });
    const pmt2 = await h.verifyPayment(w2, {
      currency: 'USD',
      rate: '133.470000',
      receivedOn: '2026-11-10',
      amount: '0.02',
    });
    const dupAlloc = await withTx(h.db, w2.scope, w2.user, async (tx) => {
      const [allocation] = await tx
        .insert(openItemAllocations)
        .values({
          ...w2.scope,
          debitItemId: inv2.openItemId,
          creditItemId: pmt2.openItemId,
          amount: '0.01',
          createdBy: w2.user.id,
        })
        .returning();
      const [event] = await tx
        .insert(postingEvents)
        .values({
          ...w2.scope,
          sourceType: 'allocation',
          sourceId: allocation!.id,
          event: 'allocation',
          payload: {
            debitItemId: inv2.openItemId,
            creditItemId: pmt2.openItemId,
            amount: '0.01',
            currency: 'USD',
          },
          createdBy: w2.user.id,
          accountingDate: '2026-11-10',
        })
        .returning({ id: postingEvents.id });
      return { allocationId: allocation!.id, eventId: event!.id };
    });
    await h.ownerPool.query(
      `DO $$
       DECLARE v_row app.open_item_allocations%ROWTYPE;
       BEGIN
         SELECT * INTO v_row FROM app.open_item_allocations WHERE id = $1::uuid;
         PERFORM set_config('bos.actor_kind', 'system', true);
         PERFORM set_config('bos.actor_id', 'system:test-dup', true);
         PERFORM audit.append(
           v_row.tenant_id,
           v_row.organization_id,
           'open_item_allocations.insert',
           'open_item_allocations',
           v_row.id::text,
           NULL,
           to_jsonb(v_row),
           NULL
         );
       END $$;`.replace('$1::uuid', `'${dupAlloc.allocationId}'::uuid`),
    );
    expect(await h.poster.postOne(w2.scope, dupAlloc.eventId)).toBe('exception');
    const [dupEx] = await withTx(h.db, w2.scope, systemActor('test'), (tx) =>
      tx
        .select()
        .from(postingExceptions)
        .where(
          scoped(w2.scope).where(
            postingExceptions,
            eq(postingExceptions.postingEventId, dupAlloc.eventId),
          ),
        ),
    );
    expect(dupEx).toMatchObject({
      code: 'SOURCE_MISSING',
      detail: { cause: 'legacy_order_unproven', phase: 'preflight' },
    });
  });
});

describe('vendor bill and payout loaders', () => {
  it('L9 a bill gives expense, input VAT and TDS per line with links', async () => {
    const w = await h.newWorld();
    const bill = await h.approveBill(w, {
      invoiceDate: '2026-11-10',
      lines: [
        { net: '1000.00', vat: '130.00', creditable: true, tds: '15.00' },
        { net: '500.00', vat: '65.00', creditable: false, tds: '0.00' },
      ],
    });
    const loaded = await loadEvent(w.scope, bill.eventId);
    expect(loaded).not.toBeNull();
    expect(loaded).toMatchObject({
      eventType: 'vendor_bill_posted',
      sourceType: 'vendor_bill',
      sourceId: bill.billId,
      accountingDate: '2026-11-10',
      documentDate: '2026-11-10',
      party: { kind: 'vendor', id: w.vendorId },
    });
    expect(
      loaded!.components.map((c) => ({ key: c.key, amount: c.amount, link: c.link, dims: c.dims })),
    ).toEqual([
      {
        key: 'expense',
        amount: '1000.00',
        link: { ownerType: 'expense_account', ownerId: w.expenseAccountId },
        dims: { openItemId: bill.openItemId, taxCodeId: w.taxCodeCreditable },
      },
      {
        key: 'vat_input',
        amount: '130.00',
        link: undefined,
        dims: { openItemId: bill.openItemId, taxCodeId: w.taxCodeCreditable },
      },
      {
        key: 'tds',
        amount: '15.00',
        link: undefined,
        dims: { openItemId: bill.openItemId, withholdingCodeId: w.withholdingCodeId },
      },
      {
        key: 'expense',
        amount: '565.00',
        link: { ownerType: 'expense_account', ownerId: w.expenseAccountId },
        dims: { openItemId: bill.openItemId, taxCodeId: w.taxCodeNonCreditable },
      },
    ]);
  });

  it('L10 a void gives the same components dated on the void day', async () => {
    const w = await h.newWorld();
    const bill = await h.approveBill(w, {
      invoiceDate: '2026-11-10',
      lines: [{ net: '1000.00', vat: '130.00', creditable: true, tds: '15.00' }],
    });
    const voided = await h.voidBill(w, bill.billId, '2026-11-20');
    const loaded = await loadEvent(w.scope, voided.eventId);
    expect(loaded).not.toBeNull();
    expect(loaded).toMatchObject({
      eventType: 'vendor_debit_note_issued',
      sourceType: 'vendor_debit_note',
      sourceId: bill.billId,
      accountingDate: '2026-11-20',
      documentDate: '2026-11-20',
    });
    expect(
      loaded!.components.map((c) => ({
        key: c.key,
        amount: c.amount,
        openItemId: c.dims?.openItemId,
      })),
    ).toEqual([
      { key: 'expense', amount: '1000.00', openItemId: voided.debitItemId },
      { key: 'vat_input', amount: '130.00', openItemId: voided.debitItemId },
      { key: 'tds', amount: '15.00', openItemId: voided.debitItemId },
    ]);
  });
});

describe('missing source and stored accounting date', () => {
  it('L11 a missing source row gives null', async () => {
    const w = await h.newWorld();
    const cases: { sourceType: string; event: string }[] = [
      { sourceType: 'tax_invoice', event: 'invoice_issued' },
      { sourceType: 'payment', event: 'payment_verified' },
      { sourceType: 'allocation', event: 'allocation' },
      { sourceType: 'vendor_bill', event: 'vendor_bill_posted' },
      { sourceType: 'vendor_payment', event: 'vendor_payment_made' },
    ];
    for (const c of cases) {
      const id = await withTx(h.db, w.scope, w.user, async (tx: DbTransaction) => {
        const { event } = await h.ledger.recordEvent(tx, w.scope, w.user, {
          sourceType: c.sourceType as never,
          sourceId: randomUUID(),
          event: c.event as never,
          accountingDate: '2026-11-25',
        });
        return event.id;
      });
      expect(await loadEvent(w.scope, id), c.event).toBeNull();
    }
  });

  it('L12 a stored accounting date wins over the derived one', async () => {
    const w = await h.newWorld();
    const inv = await h.issueInvoice(w, {
      issueDate: '2026-11-10',
      lines: [{ supplyKind: 'service', taxable: '100.00', vat: '0.00' }],
    });
    const storedEventId = await withTx(h.db, w.scope, w.user, async (tx) => {
      const [origItem] = await tx
        .select()
        .from(openItems)
        .where(scoped(w.scope).where(openItems, eq(openItems.id, inv.openItemId)));
      const dn = await h.ledger.openItem(tx, w.scope, w.user, {
        side: 'receivable',
        direction: 'debit',
        partyId: w.customerId,
        sourceType: 'debit_note',
        sourceId: inv.invoiceId,
        currency: origItem!.currency,
        amount: origItem!.amount,
        amountNpr: origItem!.amountNpr,
        fxRate: origItem!.fxRate,
        documentDate: '2026-11-10',
        accountingDate: '2026-11-10',
      });
      const [inserted] = await tx
        .insert(postingEvents)
        .values({
          ...w.scope,
          sourceType: 'debit_note',
          sourceId: inv.invoiceId,
          event: 'debit_note_issued',
          accountingDate: '2026-11-25',
          createdBy: w.user.id,
        })
        .returning({ id: postingEvents.id });
      void dn;
      return inserted!.id;
    });
    const row = await eventRow(w.scope, storedEventId);
    const loaded = await withTx(h.db, w.scope, systemActor('test'), (tx) =>
      h.loaders.loaderFor('debit_note_issued')!.load(tx, w.scope, row),
    );
    expect(loaded).not.toBeNull();
    expect(loaded!.accountingDate).toBe('2026-11-25');
    expect(loaded!.documentDate).toBe('2026-11-10');
  });
});
