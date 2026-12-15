import { randomUUID } from 'node:crypto';

import type { PostingEventV2 } from '@bos/contracts';
import { glAccounts, glBooks, manualJournalLines, manualJournals, postingEvents } from '@bos/db';
import { drizzle } from 'drizzle-orm/node-postgres';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { TenantRunner } from '../../../platform/db/tenant-run';
import { READ_ONLY, systemActor, withTx } from '../../../platform/db/tx';
import { GlPostSweeper } from '../engine/gl-post.sweeper';
import { createLoaderHarness, type LoaderHarness, type World } from '../loaders/test/harness';
import { manualJournalPostingEvent } from '../manual-journals/gl-manual-journals.rules';

let h: LoaderHarness;

beforeAll(async () => {
  h = await createLoaderHarness(drizzle);
});

afterAll(async () => {
  await h?.stop();
});

async function openingItemEvent(w: World, accountingDate: string) {
  const sourceId = randomUUID();
  return withTx(h.db, w.scope, w.user, async (tx) => {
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
      documentDate: accountingDate,
      accountingDate,
    });
    const result = await h.ledger.recordPosting(
      tx,
      w.scope,
      w.user,
      {
        eventType: 'finance.opening_item.recorded',
        sourceType: 'opening_receivable',
        sourceId,
        accountingDate,
        documentDate: accountingDate,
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
    return { eventId: result.event.id, itemId: item.id };
  });
}

async function setStart(w: World, booksStartDate: string) {
  await withTx(h.db, w.scope, w.user, async (tx) => {
    await tx
      .update(glBooks)
      .set({ booksStartDate })
      .where(
        and(
          eq(glBooks.tenantId, w.scope.tenantId),
          eq(glBooks.organizationId, w.scope.organizationId),
        ),
      );
  });
}

describe('opening posting dates', () => {
  it('E2 counts the opening event before the start and the sweeper excludes an ordinary event', async () => {
    const w = await h.newWorld();
    await h.seedBooks(w, { booksStartDate: null });
    const opening = await openingItemEvent(w, '2026-07-16');
    const ordinary = await withTx(h.db, w.scope, w.user, async (tx) => {
      const result = await h.ledger.recordPosting(tx, w.scope, w.user, {
        eventType: 'finance.manual_journal.posted',
        sourceType: 'manual_journal',
        sourceId: randomUUID(),
        accountingDate: '2026-07-16',
        documentDate: '2026-07-16',
        currency: 'NPR',
        fxRate: '1',
        components: [],
      } satisfies PostingEventV2);
      return result.event.id;
    });
    await setStart(w, '2026-07-17');

    const count = await withTx(
      h.db,
      w.scope,
      w.user,
      (tx) => h.poster.unpostedCount(tx, w.scope),
      READ_ONLY,
    );
    const sweeper = new GlPostSweeper(h.moduleRef.get(TenantRunner), h.poster);

    expect(count).toBe(1);
    expect(await sweeper.candidates(w.scope, w.user)).toEqual([opening.eventId]);
    expect(opening.eventId).not.toBe(ordinary);
  });

  it('E3 includes a posted opening event in T1 coverage', async () => {
    const w = await h.newWorld();
    await h.seedBooks(w, { booksStartDate: '2026-07-17' });
    const opening = await openingItemEvent(w, '2026-07-16');

    expect((await h.postAll(w))[opening.eventId]).toBe('posted');
    const t1 = (await h.tieOuts(w, '2099-12-31')).find((row) => row.key === 'T1');

    expect(t1).toMatchObject({ left: '1.00', right: '1.00', difference: '0.00' });
  });

  it('E4 posts an opening journal on the opening date and skips an adjustment journal', async () => {
    const w = await h.newWorld();
    await h.seedBooks(w, { booksStartDate: null });
    const accounts = await withTx(h.db, w.scope, w.user, async (tx) =>
      tx
        .select({ id: glAccounts.id, code: glAccounts.code })
        .from(glAccounts)
        .where(
          and(
            eq(glAccounts.tenantId, w.scope.tenantId),
            eq(glAccounts.organizationId, w.scope.organizationId),
          ),
        ),
    );
    const debitAccount = accounts.find((account) => account.code === 'R-opening_balance_equity');
    const creditAccount = accounts.find((account) => account.code === 'R-revenue_services');
    if (debitAccount === undefined || creditAccount === undefined)
      throw new Error('opening journal test accounts were not seeded');

    const events = await withTx(h.db, w.scope, w.user, async (tx) => {
      const rows = await tx
        .insert(manualJournals)
        .values(
          (['opening', 'adjustment'] as const).map((kind, index) => ({
            ...w.scope,
            id: randomUUID(),
            kind,
            accountingDate: '2026-07-16',
            memo: `${kind} test`,
            status: 'posted' as const,
            number: `MJ-TEST-${index + 1}`,
            seq: index + 1,
            fiscalYear: 'TEST-F33',
            preparedBy: w.user.id,
            totalNpr: '100.00',
            postedAt: new Date(),
          })),
        )
        .returning();
      const lines = await tx
        .insert(manualJournalLines)
        .values(
          rows.flatMap((row) => [
            {
              ...w.scope,
              manualJournalId: row.id,
              lineNo: 1,
              glAccountId: debitAccount.id,
              side: 'debit' as const,
              currency: 'NPR',
              amount: '100.00',
              fxRate: '1',
              amountNpr: '100.00',
            },
            {
              ...w.scope,
              manualJournalId: row.id,
              lineNo: 2,
              glAccountId: creditAccount.id,
              side: 'credit' as const,
              currency: 'NPR',
              amount: '100.00',
              fxRate: '1',
              amountNpr: '100.00',
            },
          ]),
        )
        .returning();
      const result: { kind: string; id: string; eventId: string }[] = [];
      for (const row of rows) {
        const event = manualJournalPostingEvent(
          row,
          lines.filter((line) => line.manualJournalId === row.id),
        );
        const [saved] = await tx
          .insert(postingEvents)
          .values({
            ...w.scope,
            sourceType: event.sourceType,
            sourceId: event.sourceId,
            event: event.eventType,
            payload: event,
            createdBy: w.user.id,
            schemaVersion: 2,
            accountingDate: event.accountingDate,
          })
          .returning({ id: postingEvents.id });
        result.push({ kind: row.kind, id: row.id, eventId: saved!.id });
      }
      return result;
    });
    await setStart(w, '2026-07-17');

    const opening = events.find((event) => event.kind === 'opening')!;
    const adjustment = events.find((event) => event.kind === 'adjustment')!;

    expect(await h.poster.postOne(w.scope, opening.eventId)).toBe('posted');
    expect(await h.poster.postOne(w.scope, adjustment.eventId)).toBe('skipped');
    expect(
      await withTx(h.db, w.scope, w.user, (tx) => h.poster.unpostedCount(tx, w.scope), READ_ONLY),
    ).toBe(0);
    expect(
      await new GlPostSweeper(h.moduleRef.get(TenantRunner), h.poster).candidates(w.scope, w.user),
    ).toEqual([]);
  });
});
