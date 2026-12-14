import {
  journals,
  notifications,
  postingEvents,
  postingExceptions,
  postingRuleSets,
  scoped,
} from '@bos/db';
import { and, eq, like } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { systemActor, withTx } from '../../../platform/db/tx';
import { lockBooks } from './books-lock';
import { readBooks } from './journal-builder';
import { createLoaderHarness, type LoaderHarness, type World } from '../loaders/test/harness';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let h: LoaderHarness;

beforeAll(async () => {
  h = await createLoaderHarness(drizzle);
});

afterAll(async () => {
  await h?.stop();
});

async function postInGeneration(w: World, eventId: string) {
  return withTx(h.db, w.scope, systemActor('gl-poster-generation-test'), async (tx) => {
    await lockBooks(tx, w.scope, 'share');
    const books = await readBooks(tx, w.scope);
    const [row] = await tx
      .select()
      .from(postingEvents)
      .where(scoped(w.scope).where(postingEvents, eq(postingEvents.id, eventId)));
    if (!row) throw new Error(`posting event ${eventId} not found`);
    return h.poster.postIntoGeneration(tx, w.scope, { ...books, generation: 2 }, row, {
      numbered: false,
      notify: false,
    });
  });
}

async function exceptionNotifications(w: World) {
  return withTx(h.db, w.scope, systemActor('gl-poster-generation-test'), (tx) =>
    tx
      .select({ dedupeKey: notifications.dedupeKey })
      .from(notifications)
      .where(
        scoped(w.scope).where(notifications, like(notifications.dedupeKey, 'gl.exception:%')),
      ),
  );
}

describe('post into a chosen generation', () => {
  it('posts into the generation it is given without a number', async () => {
    const w = await h.newWorld();
    await h.seedBooks(w, { state: 'trial', generation: 1 });
    const bill = await h.approveBill(w, {
      invoiceDate: '2026-08-17',
      lines: [{ net: '100.00', vat: '0.00' }],
    });

    await expect(postInGeneration(w, bill.eventId)).resolves.toBe('posted');

    const rows = await withTx(h.db, w.scope, systemActor('gl-poster-generation-test'), (tx) =>
      tx
        .select({ generation: journals.generation, number: journals.number })
        .from(journals)
        .where(scoped(w.scope).where(journals, eq(journals.postingEventId, bill.eventId))),
    );
    expect(rows).toEqual([{ generation: 2, number: null }]);
    await expect(exceptionNotifications(w)).resolves.toEqual([]);
  });

  it('a failure inside a run writes the exception without a notice', async () => {
    const w = await h.newWorld();
    await h.seedBooks(w, { state: 'trial', generation: 1 });
    const bill = await h.approveBill(w, {
      invoiceDate: '2026-08-17',
      lines: [{ net: '100.00', vat: '0.00' }],
    });
    await withTx(h.db, w.scope, systemActor('gl-poster-generation-test'), async (tx) => {
      const [active] = await tx
        .select({ id: postingRuleSets.id, version: postingRuleSets.version })
        .from(postingRuleSets)
        .where(
          scoped(w.scope).where(
            postingRuleSets,
            eq(postingRuleSets.status, 'active'),
          ),
        );
      if (!active) throw new Error('active rule set not found');
      await tx
        .update(postingRuleSets)
        .set({ status: 'retired', retiredAt: new Date() })
        .where(eq(postingRuleSets.id, active.id));
      await tx.insert(postingRuleSets).values({
        ...w.scope,
        version: active.version + 1,
        status: 'active',
        effectiveFrom: '2000-01-01',
        isExample: true,
        createdBy: w.user.id,
        activatedAt: new Date(),
      });
    });

    await expect(postInGeneration(w, bill.eventId)).resolves.toBe('exception');

    const exceptions = await withTx(h.db, w.scope, systemActor('gl-poster-generation-test'), (tx) =>
      tx
        .select({ id: postingExceptions.id, status: postingExceptions.status })
        .from(postingExceptions)
        .where(
          scoped(
            w.scope,
          ).where(
            postingExceptions,
            and(
              eq(postingExceptions.postingEventId, bill.eventId),
              eq(postingExceptions.generation, 2),
            ),
          ),
        ),
    );
    expect(exceptions).toHaveLength(1);
    expect(exceptions[0]?.status).toBe('open');
    await expect(exceptionNotifications(w)).resolves.toEqual([]);
  });
});
