import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asc, eq } from 'drizzle-orm';

import {
  fiscalPeriods,
  fiscalYears,
  glAccounts,
  glBooks,
  journalLines,
  journals,
  postingRuleSets,
  scoped,
} from '@bos/db';
import { AuditService } from '../../../platform/audit/audit.service';
import { READ_ONLY, systemActor, withTx } from '../../../platform/db/tx';
import { NumberingService } from '../../../platform/settings/numbering.service';
import { createLoaderHarness, type LoaderHarness, type World } from '../loaders/test/harness';
import { GlRepostService } from './gl-repost.service';

let harness: LoaderHarness;
let owner: World;
let foreign: World;
let liveWorld: World;
let journalId: string;

beforeAll(async () => {
  harness = await createLoaderHarness(drizzle);
  owner = await harness.newWorld();
  foreign = await harness.newWorld();
  liveWorld = await harness.newWorld();
  await harness.seedBooks(owner, { state: 'trial' });
  await harness.seedBooks(foreign, { state: 'trial' });
  await harness.seedBooks(liveWorld, { state: 'trial' });
  await withTx(harness.db, liveWorld.scope, systemActor('repost-test'), async (tx) => {
    const [year] = await tx
      .insert(fiscalYears)
      .values({
        ...liveWorld.scope,
        label: '2083/84',
        startDate: '2026-04-14',
        endDate: '2027-04-13',
        createdBy: liveWorld.user.id,
      })
      .returning({ id: fiscalYears.id });
    await tx.insert(fiscalPeriods).values({
      ...liveWorld.scope,
      fiscalYearId: year!.id,
      periodNo: 4,
      bsYear: 2083,
      bsMonth: 4,
      name: 'Shrawan 2083',
      startDate: '2026-07-17',
      endDate: '2026-08-16',
    });
  });
  await harness.issueInvoice(liveWorld, {
    issueDate: '2026-07-18',
    lines: [{ supplyKind: 'goods', taxable: '100.00', vat: '13.00' }],
  });
  const livePosts = await harness.postAll(liveWorld);
  if (!Object.values(livePosts).includes('posted'))
    throw new Error(
      `invoice did not post for repost integration test: ${JSON.stringify(livePosts)}`,
    );
  await withTx(harness.db, liveWorld.scope, systemActor('repost-test'), async (tx) => {
    await tx
      .update(glAccounts)
      .set({ isExample: false })
      .where(scoped(liveWorld.scope).where(glAccounts));
    await tx
      .update(postingRuleSets)
      .set({ isExample: false })
      .where(scoped(liveWorld.scope).where(postingRuleSets));
    await tx
      .update(glBooks)
      .set({ state: 'live', openedAt: new Date(), openedBy: liveWorld.user.id })
      .where(scoped(liveWorld.scope).where(glBooks));
  });
  await harness.issueInvoice(owner, {
    issueDate: '2026-07-18',
    lines: [{ supplyKind: 'goods', taxable: '100.00', vat: '13.00' }],
  });
  await harness.postAll(owner);
  const journalService = new (await import('../journals/gl-journals.service')).GlJournalsService(
    harness.db,
    {
      current: () => ({ scope: owner.scope, actor: owner.user, principal: { grants: new Map() } }),
    } as never,
    { record: () => Promise.resolve(undefined) } as unknown as AuditService,
    {} as never,
  );
  const listed = await journalService.list({ limit: 100, offset: 0 });
  journalId = listed.items[0]!.id;
});

afterAll(async () => {
  await harness?.stop();
});

describe('journal repost tenant and books checks', () => {
  it('conceals a foreign journal before returning the own-journal books state error', async () => {
    const repost = new GlRepostService(harness.loaders, new NumberingService(), {
      record: () => Promise.resolve(undefined),
    } as unknown as AuditService);
    const foreignError = await withTx(harness.db, foreign.scope, foreign.user, (tx) =>
      repost.repost(tx, foreign.scope, foreign.user, journalId, {
        expectedVersion: 1,
        reason: 'Wrong account',
      }),
    ).catch((error: unknown) => error);
    expect(foreignError).toMatchObject({ status: 404, response: { code: 'not_found' } });

    const ownError = await withTx(harness.db, owner.scope, owner.user, (tx) =>
      repost.repost(tx, owner.scope, owner.user, journalId, {
        expectedVersion: 1,
        reason: 'Wrong account',
      }),
    ).catch((error: unknown) => error);
    expect(ownError).toMatchObject({ status: 409, response: { code: 'books_not_live' } });
  });

  it('writes the reversal and replacement revisions together for live books', async () => {
    const journalService = new (await import('../journals/gl-journals.service')).GlJournalsService(
      harness.db,
      {
        current: () => ({
          scope: liveWorld.scope,
          actor: liveWorld.user,
          principal: { grants: new Map() },
        }),
      } as never,
      { record: () => Promise.resolve(undefined) } as unknown as AuditService,
      {} as never,
    );
    const listed = await journalService.list({ limit: 100, offset: 0 });
    const original = listed.items.find((row) => row.sourceType === 'tax_invoice');
    expect(original).toBeDefined();
    const repost = new GlRepostService(harness.loaders, new NumberingService(), {
      record: () => Promise.resolve(undefined),
    } as unknown as AuditService);
    const replacement = await withTx(harness.db, liveWorld.scope, liveWorld.user, (tx) =>
      repost.repost(tx, liveWorld.scope, liveWorld.user, original!.id, {
        expectedVersion: original!.revision,
        reason: 'Rebuild the invoice posting',
      }),
    );
    expect(replacement.row.revision).toBe(original!.revision + 2);
    expect(replacement.row.journalType).toBe('system');

    const revisions = await withTx(
      harness.db,
      liveWorld.scope,
      systemActor('repost-test'),
      async (tx) => {
        const rows = await tx
          .select()
          .from(journals)
          .where(
            scoped(liveWorld.scope).where(
              journals,
              eq(journals.postingEventId, original!.postingEventId),
            ),
          )
          .orderBy(asc(journals.revision));
        const lines = await tx
          .select()
          .from(journalLines)
          .where(scoped(liveWorld.scope).where(journalLines));
        return { rows, lines };
      },
      READ_ONLY,
    );
    const reversal = revisions.rows.find((row) => row.journalType === 'reversal');
    expect(reversal?.revision).toBe(original!.revision + 1);
    expect(reversal?.reversesJournalId).toBe(original!.id);
    const originalLines = revisions.lines.filter((line) => line.journalId === original!.id);
    const reversalLines = revisions.lines.filter((line) => line.journalId === reversal!.id);
    expect(reversalLines).toHaveLength(originalLines.length);
    expect(reversalLines.map((line) => [line.debitNpr, line.creditNpr])).toEqual(
      originalLines.map((line) => [line.creditNpr, line.debitNpr]),
    );
  });
});
