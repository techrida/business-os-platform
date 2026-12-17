import { randomUUID } from 'node:crypto';

import { and, count, eq, lte, lt, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import {
  glBooks,
  journalLines,
  journals,
  notifications,
  openItems,
  payments,
  postingEvents,
  postingExceptions,
  postingRuns,
  scoped,
} from '@bos/db';
import { systemActor, withTx } from '../../../platform/db/tx';
import { createLoaderHarness, type LoaderHarness, type World } from '../loaders/test/harness';
import { bootBooks } from './test/books-harness';

let h: LoaderHarness;

beforeAll(async () => {
  h = await createLoaderHarness(drizzle);
});

afterAll(async () => {
  await h?.stop();
});

async function runGeneration(w: World, generation: number) {
  const { rebuild } = await bootBooks(h, w);
  const run = await withTx(h.db, w.scope, systemActor('books-test'), (tx) =>
    rebuild.startRun(tx, w.scope, 'rebuild', generation, w.user.id),
  );
  await rebuild.run(w.scope, run.id);
  const [finished] = await withTx(h.db, w.scope, systemActor('books-test'), (tx) =>
    tx
      .select()
      .from(postingRuns)
      .where(scoped(w.scope).where(postingRuns, eq(postingRuns.id, run.id))),
  );
  if (!finished) throw new Error('rebuild run was not found');
  return finished;
}

async function totals(w: World, generation: number) {
  return withTx(h.db, w.scope, systemActor('books-test'), async (tx) =>
    tx
      .select({
        account: journalLines.glAccountId,
        debit: sql<string>`coalesce(sum(${journalLines.debitNpr}), 0)::text`,
        credit: sql<string>`coalesce(sum(${journalLines.creditNpr}), 0)::text`,
      })
      .from(journalLines)
      .where(scoped(w.scope).where(journalLines, eq(journalLines.generation, generation)))
      .groupBy(journalLines.glAccountId)
      .orderBy(journalLines.glAccountId),
  );
}

async function totalsBefore(w: World, generation: number, date: string) {
  return withTx(h.db, w.scope, systemActor('books-test'), async (tx) =>
    tx
      .select({
        account: journalLines.glAccountId,
        debit: sql<string>`coalesce(sum(${journalLines.debitNpr}), 0)::text`,
        credit: sql<string>`coalesce(sum(${journalLines.creditNpr}), 0)::text`,
      })
      .from(journalLines)
      .innerJoin(
        journals,
        and(
          eq(journals.tenantId, journalLines.tenantId),
          eq(journals.organizationId, journalLines.organizationId),
          eq(journals.id, journalLines.journalId),
        ),
      )
      .where(
        and(
          scoped(w.scope).where(journalLines),
          eq(journals.generation, generation),
          lt(journals.accountingDate, date),
        ),
      )
      .groupBy(journalLines.glAccountId)
      .orderBy(journalLines.glAccountId),
  );
}

async function totalsThrough(w: World, generation: number, date: string) {
  return withTx(h.db, w.scope, systemActor('books-test'), async (tx) =>
    tx
      .select({
        account: journalLines.glAccountId,
        debit: sql<string>`coalesce(sum(${journalLines.debitNpr}), 0)::text`,
        credit: sql<string>`coalesce(sum(${journalLines.creditNpr}), 0)::text`,
      })
      .from(journalLines)
      .innerJoin(
        journals,
        and(
          eq(journals.tenantId, journalLines.tenantId),
          eq(journals.organizationId, journalLines.organizationId),
          eq(journals.id, journalLines.journalId),
        ),
      )
      .where(
        and(
          scoped(w.scope).where(journalLines),
          eq(journals.generation, generation),
          lte(journals.accountingDate, date),
        ),
      )
      .groupBy(journalLines.glAccountId)
      .orderBy(journalLines.glAccountId),
  );
}

async function readRun(w: World, id: string) {
  const [run] = await withTx(h.db, w.scope, systemActor('books-test'), (tx) =>
    tx
      .select()
      .from(postingRuns)
      .where(scoped(w.scope).where(postingRuns, eq(postingRuns.id, id))),
  );
  if (!run) throw new Error('posting run was not found');
  return run;
}

describe('Books rebuild', () => {
  it('R1 rebuilding twice gives identical totals and two later generations', async () => {
    const w = await h.newWorld();
    await h.seedBooks(w, { generation: 1, booksStartDate: '2026-01-01' });
    await h.issueInvoice(w, {
      issueDate: '2026-08-20',
      lines: [{ supplyKind: 'service', taxable: '10.00', vat: '1.30' }],
    });
    const first = await runGeneration(w, 1);
    const second = await runGeneration(w, 2);
    const third = await runGeneration(w, 3);
    expect([first.status, second.status, third.status]).toEqual(['clean', 'clean', 'clean']);
    expect(await totals(w, 2)).toEqual(await totals(w, 3));
    const [books] = await withTx(h.db, w.scope, systemActor('books-test'), (tx) =>
      tx.select().from(glBooks).where(scoped(w.scope).where(glBooks)),
    );
    expect(books?.currentGeneration).toBe(3);
  });

  it('R2 a stopped run resumes after the last committed chunk', async () => {
    const w = await h.newWorld();
    await h.seedBooks(w, { generation: 1, booksStartDate: '2026-01-01' });
    const base = await h.issueInvoice(w, {
      issueDate: '2026-08-20',
      lines: [{ supplyKind: 'service', taxable: '1.00', vat: '0.13' }],
    });
    const [sample] = await withTx(h.db, w.scope, systemActor('books-test'), (tx) =>
      tx
        .select()
        .from(postingEvents)
        .where(scoped(w.scope).where(postingEvents, eq(postingEvents.id, base.eventId))),
    );
    if (!sample) throw new Error('base posting event was not found');
    const loader = h.loaders.loaderFor(sample.event);
    if (!loader) throw new Error('invoice posting loader was not registered');
    const payload = await withTx(h.db, w.scope, systemActor('books-test'), (tx) =>
      loader.load(tx, w.scope, sample),
    );
    if (!payload) throw new Error('base invoice could not be loaded');
    const payloadObject = JSON.parse(JSON.stringify(payload)) as Record<string, unknown>;
    const components = payloadObject.components as Record<string, unknown>[];
    const normalizedPayload = {
      ...payloadObject,
      components: components.map((component) => {
        const normalized = { ...component };
        delete normalized.sourceMoney;
        return normalized;
      }),
    };
    const clones = Array.from({ length: 1_099 }, () => ({
      ...w.scope,
      sourceType: 'tax_invoice',
      sourceId: randomUUID(),
      event: sample.event,
      payload: { ...normalizedPayload, components: [] },
      schemaVersion: 2,
      accountingDate: '2026-08-20',
      createdBy: w.user.id,
    }));
    await withTx(h.db, w.scope, systemActor('books-test'), (tx) =>
      tx.insert(postingEvents).values(clones),
    );

    const { rebuild } = await bootBooks(h, w);
    const run = await withTx(h.db, w.scope, systemActor('books-test'), (tx) =>
      rebuild.startRun(tx, w.scope, 'rebuild', 1, w.user.id),
    );
    const original = h.poster.postIntoGeneration.bind(h.poster);
    let calls = 0;
    const spy = vi.spyOn(h.poster, 'postIntoGeneration').mockImplementation(async (...args) => {
      calls += 1;
      if (calls === 701) throw new Error('stop');
      return original(...args);
    });
    try {
      await expect(rebuild.run(w.scope, run.id)).rejects.toThrow('stop');
    } finally {
      spy.mockRestore();
    }
    expect(await readRun(w, run.id)).toMatchObject({ status: 'running', eventCount: 500 });
    const [current] = await withTx(h.db, w.scope, systemActor('books-test'), (tx) =>
      tx
        .select({ generation: glBooks.currentGeneration })
        .from(glBooks)
        .where(scoped(w.scope).where(glBooks)),
    );
    expect(current?.generation).toBe(1);

    await rebuild.run(w.scope, run.id);
    const finished = await readRun(w, run.id);
    expect(finished.status).toBe('clean');
    expect(finished.eventCount).toBe(1_100);
    const [journalCount] = await withTx(h.db, w.scope, systemActor('books-test'), (tx) =>
      tx
        .select({ total: count(journals.id) })
        .from(journals)
        .where(scoped(w.scope).where(journals, eq(journals.generation, 1))),
    );
    expect(journalCount?.total).toBe(1);
  }, 30_000);

  it('R3 an injected one-paisa difference gives not_clean', async () => {
    const w = await h.newWorld();
    await h.seedBooks(w, { generation: 1, booksStartDate: '2026-01-01' });
    await withTx(h.db, w.scope, systemActor('books-test'), async (tx) => {
      await tx.insert(openItems).values({
        ...w.scope,
        side: 'receivable',
        direction: 'debit',
        customerPartyId: w.customerId,
        sourceType: 'tax_invoice',
        sourceId: randomUUID(),
        currency: 'NPR',
        amount: '0.01',
        amountNpr: '0.01',
        fxRate: '1.000000',
        documentDate: '2026-08-20',
        createdBy: w.user.id,
      });
    });
    const run = await runGeneration(w, 1);
    expect(run.status).toBe('not_clean');
    expect(run.report.tieOuts?.find((tieOut) => tieOut.key === 'T3')?.difference).toBe('-0.01');
  });

  it('R4 an event created after catch-up is deferred by the poster and included once at switch', async () => {
    const w = await h.newWorld();
    await h.seedBooks(w, { generation: 1, booksStartDate: '2026-01-01' });
    await h.issueInvoice(w, {
      issueDate: '2026-08-20',
      lines: [{ supplyKind: 'service', taxable: '1.00', vat: '0.13' }],
    });
    await runGeneration(w, 1);
    const { rebuild } = await bootBooks(h, w);
    const run = await withTx(h.db, w.scope, systemActor('books-test'), (tx) =>
      rebuild.startRun(tx, w.scope, 'rebuild', 2, w.user.id),
    );
    await rebuild.catchUp(w.scope, run.id);
    const late = await h.issueInvoice(w, {
      issueDate: '2026-08-21',
      lines: [{ supplyKind: 'service', taxable: '2.00', vat: '0.26' }],
    });
    expect(await h.poster.postOne(w.scope, late.eventId)).toBe('skipped');
    await rebuild.switchOver(w.scope, run.id);
    const [countForEvent] = await withTx(h.db, w.scope, systemActor('books-test'), (tx) =>
      tx
        .select({ total: count(journals.id) })
        .from(journals)
        .where(
          and(
            scoped(w.scope).where(journals),
            eq(journals.postingEventId, late.eventId),
            eq(journals.generation, 2),
          ),
        ),
    );
    expect(countForEvent?.total).toBe(1);
  });

  it('R5 a transaction begun before the cutoff and committed after it is posted once', async () => {
    const w = await h.newWorld();
    await h.seedBooks(w, { generation: 1, booksStartDate: '2026-01-01' });
    await h.issueInvoice(w, {
      issueDate: '2026-08-20',
      lines: [{ supplyKind: 'service', taxable: '1.00', vat: '0.13' }],
    });
    await runGeneration(w, 1);
    const { rebuild } = await bootBooks(h, w);
    const run = await withTx(h.db, w.scope, systemActor('books-test'), (tx) =>
      rebuild.startRun(tx, w.scope, 'rebuild', 2, w.user.id),
    );
    await rebuild.catchUp(w.scope, run.id);

    const client = await h.appPool.connect();
    let transactionOpen = false;
    let lateEventId: string | undefined;
    try {
      await client.query('BEGIN');
      transactionOpen = true;
      await client.query(
        `SELECT set_config('bos.tenant_id', $1, true),
                set_config('bos.organization_id', $2, true),
                set_config('bos.actor_kind', 'user', true),
                set_config('bos.actor_id', $3, true),
                set_config('bos.correlation_id', $4, true)`,
        [w.scope.tenantId, w.scope.organizationId, w.user.id, `books-r5:${randomUUID()}`],
      );
      const tx = drizzle({ client: client as never });
      const [payment] = await tx
        .insert(payments)
        .values({
          ...w.scope,
          customerPartyId: w.customerId,
          status: 'submitted',
          method: 'bank_transfer',
          currency: 'NPR',
          amount: '5.00',
          tdsWithheld: '0.00',
          receivedOn: '2026-08-21',
          submittedBy: w.user.id,
          channel: 'staff',
        })
        .returning({ id: payments.id });
      if (!payment) throw new Error('late receipt was not created');
      const { item } = await h.ledger.openItem(tx as never, w.scope, w.user, {
        side: 'receivable',
        direction: 'credit',
        partyId: w.customerId,
        sourceType: 'payment',
        sourceId: payment.id,
        currency: 'NPR',
        amount: '5.00',
        amountNpr: '5.00',
        fxRate: '1.000000',
        documentDate: '2026-08-21',
        accountingDate: '2026-08-21',
      });
      const recorded = await h.ledger.recordEvent(tx as never, w.scope, w.user, {
        sourceType: 'payment',
        sourceId: payment.id,
        event: 'payment_verified',
        payload: {
          openItemId: item.id,
          currency: 'NPR',
          amount: '5.00',
          tdsWithheld: '0.00',
          settles: '5.00',
          settlesNpr: '5.00',
          fxRate: '1.000000',
          components: [
            {
              key: 'cash',
              amount: '5.00',
              amountNpr: '5.00',
              dims: { openItemId: item.id },
              sourceMoney: {
                currency: 'NPR',
                fxRate: '1.000000',
                provenance: `${payment.id}:cash`,
              },
            },
          ],
        },
        accountingDate: '2026-08-21',
      });
      await tx
        .update(payments)
        .set({
          status: 'verified',
          verifiedBy: w.verifierUserId,
          verifiedAt: new Date(),
          fxRate: '1.000000',
          amountNpr: '5.00',
          tdsNpr: '0.00',
          number: `RCPT-R5-${randomUUID().slice(0, 8)}`,
          seq: 1,
          fiscalYear: '2083/84',
        })
        .where(eq(payments.id, payment.id));
      lateEventId = recorded.event.id;

      const switching = rebuild.switchOver(w.scope, run.id);
      await new Promise((resolve) => setTimeout(resolve, 300));
      await client.query('COMMIT');
      transactionOpen = false;
      await switching;
    } finally {
      if (transactionOpen) await client.query('ROLLBACK');
      client.release();
    }

    if (!lateEventId) throw new Error('late posting event was not recorded');
    const finished = await readRun(w, run.id);
    expect(finished.status).not.toBe('running');
    const [lateEvent] = await withTx(h.db, w.scope, systemActor('books-test'), (tx) =>
      tx
        .select({ id: postingEvents.id })
        .from(postingEvents)
        .where(scoped(w.scope).where(postingEvents, eq(postingEvents.id, lateEventId))),
    );
    expect(lateEvent).toBeDefined();
    const posted = await h.postAll(w);
    expect(['posted', 'skipped']).toContain(posted[lateEventId]);
    const [countForEvent] = await withTx(h.db, w.scope, systemActor('books-test'), (tx) =>
      tx
        .select({ total: count(journals.id) })
        .from(journals)
        .where(
          and(
            scoped(w.scope).where(journals),
            eq(journals.postingEventId, lateEventId),
            eq(journals.generation, 2),
          ),
        ),
    );
    expect(countForEvent?.total).toBe(1);
  });

  it('R6 a failed run leaves the old generation visible', async () => {
    const w = await h.newWorld();
    await h.seedBooks(w, { generation: 1, booksStartDate: '2026-01-01' });
    const invoice = await h.issueInvoice(w, {
      issueDate: '2026-08-20',
      lines: [{ supplyKind: 'service', taxable: '1.00', vat: '0.13' }],
    });
    const { rebuild } = await bootBooks(h, w);
    const run = await withTx(h.db, w.scope, systemActor('books-test'), (tx) =>
      rebuild.startRun(tx, w.scope, 'rebuild', 2, w.user.id),
    );
    const spy = vi
      .spyOn(h.poster, 'postIntoGeneration')
      .mockImplementationOnce(() => Promise.reject(new Error('stop')));
    try {
      await expect(rebuild.run(w.scope, run.id)).rejects.toThrow('stop');
    } finally {
      spy.mockRestore();
    }
    await rebuild.markFailed(w.scope, run.id, 'stop');
    const finished = await readRun(w, run.id);
    expect(finished).toMatchObject({ status: 'failed', error: 'stop' });
    const [current] = await withTx(h.db, w.scope, systemActor('books-test'), (tx) =>
      tx
        .select({ generation: glBooks.currentGeneration })
        .from(glBooks)
        .where(scoped(w.scope).where(glBooks)),
    );
    expect(current?.generation).toBe(1);
    expect(invoice.eventId).toBeTruthy();
  });

  it('R7 opening and closing control totals match across generations', async () => {
    const w = await h.newWorld();
    await h.seedBooks(w, { generation: 1, booksStartDate: '2026-01-01' });
    await h.issueInvoice(w, {
      issueDate: '2026-07-20',
      lines: [{ supplyKind: 'service', taxable: '10.00', vat: '1.30' }],
    });
    await h.issueInvoice(w, {
      issueDate: '2026-08-20',
      lines: [{ supplyKind: 'goods', taxable: '20.00', vat: '2.60' }],
    });
    await runGeneration(w, 1);
    const openingBefore = await totalsBefore(w, 1, '2026-08-01');
    const closingBefore = await totalsThrough(w, 1, '2026-08-31');

    await runGeneration(w, 2);

    expect(await totalsBefore(w, 2, '2026-08-01')).toEqual(openingBefore);
    expect(await totalsThrough(w, 2, '2026-08-31')).toEqual(closingBefore);
  });

  it('R8 every event has one journal in the new generation, including a reversal', async () => {
    const w = await h.newWorld();
    await h.seedBooks(w, { generation: 1, booksStartDate: '2026-01-01' });
    const receipt = await h.verifyPayment(w, { receivedOn: '2026-08-20', amount: '5.00' });
    const reversal = await h.reversePayment(
      w,
      receipt.paymentId,
      'Duplicate receipt',
      '2026-08-21',
    );

    await runGeneration(w, 1);

    const rows = await withTx(h.db, w.scope, systemActor('books-test'), (tx) =>
      tx
        .select({
          id: journals.id,
          postingEventId: journals.postingEventId,
          reversesJournalId: journals.reversesJournalId,
        })
        .from(journals)
        .where(
          and(
            scoped(w.scope).where(journals),
            eq(journals.generation, 1),
            // Both event ids are scoped to the test entity; the journal uniqueness makes each result singular.
            sql`${journals.postingEventId} IN (${receipt.eventId}::uuid, ${reversal.eventId}::uuid)`,
          ),
        ),
    );
    const receiptJournal = rows.find((row) => row.postingEventId === receipt.eventId);
    const reversalJournal = rows.find((row) => row.postingEventId === reversal.eventId);
    expect(rows).toHaveLength(2);
    expect(receiptJournal).toBeDefined();
    expect(reversalJournal?.reversesJournalId).toBe(receiptJournal?.id);
  });

  it('R8b an opening event dated the day before the start has one journal in the rebuilt generation', async () => {
    const w = await h.newWorld();
    await h.seedBooks(w, { generation: 1, booksStartDate: '2026-07-17' });
    const sourceId = randomUUID();
    const event = await withTx(h.db, w.scope, w.user, async (tx) => {
      const { item } = await h.ledger.openItem(tx, w.scope, w.user, {
        side: 'receivable',
        direction: 'debit',
        partyId: w.customerId,
        sourceType: 'opening_receivable',
        sourceId,
        currency: 'NPR',
        amount: '100.00',
        amountNpr: '100.00',
        fxRate: '1',
        documentDate: '2026-07-16',
        accountingDate: '2026-07-16',
      });
      return h.ledger.recordPosting(
        tx,
        w.scope,
        w.user,
        {
          eventType: 'finance.opening_item.recorded',
          sourceType: 'opening_receivable',
          sourceId,
          accountingDate: '2026-07-16',
          documentDate: '2026-07-16',
          currency: 'NPR',
          fxRate: '1',
          party: { kind: 'customer', id: w.customerId },
          components: [
            {
              key: 'opening_receivable',
              amount: '100.00',
              amountNpr: '100.00',
              dims: { openItemId: item.id },
            },
          ],
        },
        { opening: true },
      );
    });

    const run = await runGeneration(w, 2);
    const rows = await withTx(h.db, w.scope, systemActor('books-test'), (tx) =>
      tx
        .select({ postingEventId: journals.postingEventId })
        .from(journals)
        .where(
          and(
            scoped(w.scope).where(journals),
            eq(journals.generation, 2),
            eq(journals.postingEventId, event.event.id),
          ),
        ),
    );

    expect(run.status).toBe('clean');
    expect(rows).toHaveLength(1);
  });

  it('R10 an ignored exception stays ignored in the next generation', async () => {
    const w = await h.newWorld();
    await h.seedBooks(w, { generation: 1, booksStartDate: '2026-01-01' });
    const sourceId = randomUUID();
    const [event] = await withTx(h.db, w.scope, systemActor('books-test'), (tx) =>
      tx
        .insert(postingEvents)
        .values({
          ...w.scope,
          sourceType: 'manual_journal',
          sourceId,
          event: 'finance.manual_journal.posted',
          schemaVersion: 2,
          accountingDate: '2026-08-20',
          payload: {
            eventType: 'finance.manual_journal.posted',
            sourceType: 'manual_journal',
            sourceId,
            accountingDate: '2026-08-20',
            documentDate: '2026-08-20',
            currency: 'NPR',
            fxRate: '1.000000',
            components: [{ key: 'unmatched_component', amount: '1.00', amountNpr: '1.00' }],
          },
          createdBy: w.user.id,
        })
        .returning({ id: postingEvents.id }),
    );
    if (!event) throw new Error('manual journal event was not created');

    await runGeneration(w, 1);
    const [exception] = await withTx(h.db, w.scope, systemActor('books-test'), (tx) =>
      tx
        .select()
        .from(postingExceptions)
        .where(
          and(
            scoped(w.scope).where(postingExceptions),
            eq(postingExceptions.postingEventId, event.id),
            eq(postingExceptions.generation, 1),
          ),
        ),
    );
    if (!exception) throw new Error('missing no-rule exception was not recorded');
    expect(exception.code).toBe('NO_RULE');
    const { exceptions } = await bootBooks(h, w);
    await exceptions.ignore(
      exception.id,
      { expectedVersion: exception.attempts, reason: 'Reviewed by Finance' },
      `ignore-${randomUUID()}`,
    );

    const nextRun = await runGeneration(w, 2);
    const [carried] = await withTx(h.db, w.scope, systemActor('books-test'), (tx) =>
      tx
        .select()
        .from(postingExceptions)
        .where(
          and(
            scoped(w.scope).where(postingExceptions),
            eq(postingExceptions.postingEventId, event.id),
            eq(postingExceptions.generation, 2),
          ),
        ),
    );
    expect(nextRun.status).toBe('clean');
    expect(carried).toMatchObject({
      status: 'ignored_with_reason',
      reason: 'Reviewed by Finance',
      resolvedBy: w.user.id,
    });
  });

  it('R9 the run notifies the person who started it', async () => {
    const w = await h.newWorld();
    await h.seedBooks(w, { generation: 1, booksStartDate: '2026-01-01' });
    await h.issueInvoice(w, {
      issueDate: '2026-08-20',
      lines: [{ supplyKind: 'service', taxable: '1.00', vat: '0.13' }],
    });
    const run = await runGeneration(w, 1);
    const rows = await withTx(h.db, w.scope, systemActor('books-test'), (tx) =>
      tx.select().from(notifications).where(scoped(w.scope).where(notifications)),
    );
    expect(rows).toContainEqual(
      expect.objectContaining({
        userId: w.user.id,
        title: 'Books rebuild finished',
        body: 'Generation 1: Clean',
        dedupeKey: `gl.run:${run.id}:finished`,
      }),
    );
  });

  it('BUG-A5 startRun maps Drizzle-wrapped 23505 on running unique index to 409 rebuild_running', async () => {
    const w = await h.newWorld();
    await h.seedBooks(w, { generation: 1, booksStartDate: '2026-01-01' });
    const { rebuild } = await bootBooks(h, w);
    await withTx(h.db, w.scope, systemActor('books-test'), (tx) =>
      rebuild.startRun(tx, w.scope, 'rebuild', 2, w.user.id),
    );
    await expect(
      withTx(h.db, w.scope, systemActor('books-test'), (tx) =>
        rebuild.startRun(tx, w.scope, 'rebuild', 3, w.user.id),
      ),
    ).rejects.toMatchObject({
      status: 409,
      response: { code: 'rebuild_running' },
    });
  });
});
