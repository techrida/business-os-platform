import { randomUUID } from 'node:crypto';

import { and, count, eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import {
  glBooks,
  journalLines,
  journals,
  notifications,
  openItems,
  postingEvents,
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
    tx.select().from(postingRuns).where(scoped(w.scope).where(postingRuns, eq(postingRuns.id, run.id))),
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

async function readRun(w: World, id: string) {
  const [run] = await withTx(h.db, w.scope, systemActor('books-test'), (tx) =>
    tx.select().from(postingRuns).where(scoped(w.scope).where(postingRuns, eq(postingRuns.id, id))),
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
      tx.select().from(postingEvents).where(scoped(w.scope).where(postingEvents, eq(postingEvents.id, base.eventId))),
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
    await withTx(h.db, w.scope, systemActor('books-test'), (tx) => tx.insert(postingEvents).values(clones));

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
      tx.select({ generation: glBooks.currentGeneration }).from(glBooks).where(scoped(w.scope).where(glBooks)),
    );
    expect(current?.generation).toBe(1);

    await rebuild.run(w.scope, run.id);
    const finished = await readRun(w, run.id);
    expect(finished.status).toBe('clean');
    expect(finished.eventCount).toBe(1_100);
    const [journalCount] = await withTx(h.db, w.scope, systemActor('books-test'), (tx) =>
      tx.select({ total: count(journals.id) }).from(journals)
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
      tx.select({ total: count(journals.id) }).from(journals).where(
        and(
          scoped(w.scope).where(journals),
          eq(journals.postingEventId, late.eventId),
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
    const spy = vi.spyOn(h.poster, 'postIntoGeneration').mockImplementationOnce(async () => {
      throw new Error('stop');
    });
    try {
      await expect(rebuild.run(w.scope, run.id)).rejects.toThrow('stop');
    } finally {
      spy.mockRestore();
    }
    await rebuild.markFailed(w.scope, run.id, 'stop');
    const finished = await readRun(w, run.id);
    expect(finished).toMatchObject({ status: 'failed', error: 'stop' });
    const [current] = await withTx(h.db, w.scope, systemActor('books-test'), (tx) =>
      tx.select({ generation: glBooks.currentGeneration }).from(glBooks).where(scoped(w.scope).where(glBooks)),
    );
    expect(current?.generation).toBe(1);
    expect(invoice.eventId).toBeTruthy();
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
});
