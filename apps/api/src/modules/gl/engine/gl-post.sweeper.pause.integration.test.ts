import { journals, postingRuns, scoped } from '@bos/db';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { TenantRunner } from '../../../platform/db/tenant-run';
import { systemActor, withTx } from '../../../platform/db/tx';
import { GlPostSweeper } from './gl-post.sweeper';
import { createLoaderHarness, type LoaderHarness } from '../loaders/test/harness';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let h: LoaderHarness;

beforeAll(async () => {
  h = await createLoaderHarness(drizzle);
});

afterAll(async () => {
  await h?.stop();
});

describe('the posting sweep pauses during a books run', () => {
  it('the sweep posts nothing while a rebuild runs', async () => {
    const w = await h.newWorld();
    await h.seedBooks(w, { state: 'trial', generation: 1 });
    const bill = await h.approveBill(w, {
      invoiceDate: '2026-08-17',
      lines: [{ net: '100.00', vat: '0.00' }],
    });
    const [run] = await withTx(h.db, w.scope, systemActor('gl-post-sweeper-pause-test'), (tx) =>
      tx
        .insert(postingRuns)
        .values({
          ...w.scope,
          kind: 'rebuild',
          generation: 2,
          startedBy: w.user.id,
        })
        .returning({ id: postingRuns.id }),
    );
    if (!run) throw new Error('running posting run was not created');

    const sweeper = new GlPostSweeper(h.moduleRef.get(TenantRunner), h.poster);
    await sweeper.sweep();
    const whileRunning = await withTx(h.db, w.scope, systemActor('gl-post-sweeper-pause-test'), (tx) =>
      tx
        .select({ id: journals.id })
        .from(journals)
        .where(scoped(w.scope).where(journals, eq(journals.postingEventId, bill.eventId))),
    );
    expect(whileRunning).toEqual([]);

    await withTx(h.db, w.scope, systemActor('gl-post-sweeper-pause-test'), (tx) =>
      tx
        .update(postingRuns)
        .set({ status: 'clean', finishedAt: new Date() })
        .where(scoped(w.scope).where(postingRuns, eq(postingRuns.id, run.id))),
    );
    await sweeper.sweep();

    const afterRun = await withTx(h.db, w.scope, systemActor('gl-post-sweeper-pause-test'), (tx) =>
      tx
        .select({ generation: journals.generation, postingEventId: journals.postingEventId })
        .from(journals)
        .where(scoped(w.scope).where(journals, eq(journals.postingEventId, bill.eventId))),
    );
    expect(afterRun).toEqual([{ generation: 1, postingEventId: bill.eventId }]);
  });
});
