import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { GL_ACCOUNT_ROLES } from '@bos/contracts';
import {
  fiscalPeriods,
  fiscalYears,
  glAccountRoles,
  glAccounts,
  glBooks,
  postingRuleSets,
  postingRuns,
  scoped,
} from '@bos/db';
import { systemActor, withTx } from '../../../platform/db/tx';
import { createLoaderHarness, type LoaderHarness, type World } from '../loaders/test/harness';
import { addRun, bootBooks, setBooks } from './test/books-harness';

let h: LoaderHarness;

beforeAll(async () => {
  h = await createLoaderHarness(drizzle);
});

afterAll(async () => {
  await h?.stop();
});

async function prepare(
  w: World,
  options: { roles?: boolean; rules?: boolean; period?: boolean } = {},
) {
  const roles = options.roles ?? true;
  const rules = options.rules ?? true;
  const period = options.period ?? true;
  await withTx(h.db, w.scope, systemActor('books-test'), async (tx) => {
    if (roles) {
      for (const role of GL_ACCOUNT_ROLES) {
        const [account] = await tx
          .insert(glAccounts)
          .values({
            ...w.scope,
            code: `B-${role.key}`,
            name: role.label,
            type: role.accountType,
            normalSide:
              role.accountType === 'asset' || role.accountType === 'expense' ? 'debit' : 'credit',
            isControl: [
              'ar_control',
              'customer_advances',
              'ap_control',
              'vendor_advances',
            ].includes(role.key),
            effectiveFrom: '2000-01-01',
          })
          .returning({ id: glAccounts.id });
        await tx.insert(glAccountRoles).values({
          ...w.scope,
          roleKey: role.key,
          glAccountId: account!.id,
          effectiveFrom: '2000-01-01',
          createdBy: w.user.id,
        });
      }
    }
    if (rules) {
      await tx.insert(postingRuleSets).values({
        ...w.scope,
        version: 1,
        status: 'active',
        effectiveFrom: '2000-01-01',
        isExample: true,
        createdBy: w.user.id,
      });
    }
    if (period) {
      const [year] = await tx
        .insert(fiscalYears)
        .values({
          ...w.scope,
          label: '2083/84',
          startDate: '2026-04-14',
          endDate: '2027-04-13',
          createdBy: w.user.id,
        })
        .returning({ id: fiscalYears.id });
      await tx.insert(fiscalPeriods).values({
        ...w.scope,
        fiscalYearId: year!.id,
        periodNo: 1,
        bsYear: 2083,
        bsMonth: 1,
        name: 'Baisakh 2083',
        startDate: '2026-04-14',
        endDate: '2026-05-14',
      });
    }
    await tx
      .insert(glBooks)
      .values({ ...w.scope })
      .onConflictDoNothing();
  });
}

function errorCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('getResponse' in error)) return undefined;
  const response = (error as { getResponse(): unknown }).getResponse();
  if (typeof response !== 'object' || response === null || !('code' in response)) return undefined;
  return String(response.code);
}

describe('Books commands', () => {
  it('reads run detail without auditing; the export command returns detail and records an audit row', async () => {
    const w = await h.newWorld();
    const run = await addRun(h, w, { generation: 1, status: 'clean' });
    const { books } = await bootBooks(h, w);

    await expect(books.getRun(run.id)).resolves.toMatchObject({
      id: run.id,
      report: { tieOuts: [] },
    });
    const beforeExport = await h.ownerPool.query(
      `SELECT 1 FROM audit.audit_events WHERE tenant_id = $1 AND organization_id = $2 AND action = 'gl.posting_run.exported' AND entity_id = $3`,
      [w.scope.tenantId, w.scope.organizationId, run.id],
    );
    expect(beforeExport.rowCount).toBe(0);

    await expect(books.exportRun(run.id)).resolves.toMatchObject({
      id: run.id,
      report: { tieOuts: [] },
    });
    const afterExport = await h.ownerPool.query(
      `SELECT 1 FROM audit.audit_events WHERE tenant_id = $1 AND organization_id = $2 AND action = 'gl.posting_run.exported' AND entity_id = $3`,
      [w.scope.tenantId, w.scope.organizationId, run.id],
    );
    expect(afterExport.rowCount).toBe(1);
  });

  it('B1 get reads defaults and counts', async () => {
    const w = await h.newWorld();
    const { books } = await bootBooks(h, w);
    const result = await books.get();
    expect(result).toMatchObject({ state: 'setup', currentGeneration: 0, unpostedEvents: 0 });
    expect(result.missingRoles.length).toBeGreaterThan(0);
  });

  it('B2 settings change and the start date is fixed when live', async () => {
    const w = await h.newWorld();
    const { books } = await bootBooks(h, w);
    const updated = await books.update(
      { expectedVersion: 1, roundingToleranceNpr: '0.10' },
      'books-update-1',
    );
    expect(updated).toMatchObject({ version: 2, roundingToleranceNpr: '0.10' });
    await setBooks(h, w, { state: 'live', openedAt: new Date(), openedBy: w.user.id });
    await expect(
      books.update({ expectedVersion: 2, booksStartDate: '2026-01-01' }, 'books-update-2'),
    ).rejects.toMatchObject({ response: { code: 'books_live' } });
    await expect(
      books.update({ expectedVersion: 1, roundingToleranceNpr: '0.25' }, 'books-update-stale'),
    ).rejects.toMatchObject({ response: { code: 'conflict' } });
  });

  it('B3 start trial refuses missing roles, rule set and periods', async () => {
    const missingRolesWorld = await h.newWorld();
    const missingRoles = await bootBooks(h, missingRolesWorld);
    await expect(
      missingRoles.books.startTrial({ expectedVersion: 1 }, 'trial-missing-roles'),
    ).rejects.toSatisfy((error: unknown) => errorCode(error) === 'books_roles_missing');

    const missingRulesWorld = await h.newWorld();
    await prepare(missingRulesWorld, { rules: false, period: true });
    const missingRules = await bootBooks(h, missingRulesWorld);
    await expect(
      missingRules.books.startTrial({ expectedVersion: 1 }, 'trial-missing-rules'),
    ).rejects.toSatisfy((error: unknown) => errorCode(error) === 'books_no_rule_set');

    const missingPeriodWorld = await h.newWorld();
    await prepare(missingPeriodWorld, { period: false });
    const missingPeriod = await bootBooks(h, missingPeriodWorld);
    await expect(
      missingPeriod.books.startTrial({ expectedVersion: 1 }, 'trial-missing-period'),
    ).rejects.toSatisfy((error: unknown) => errorCode(error) === 'books_no_periods');
  });

  it('B4 start trial moves to trial with generation 1 and a run', async () => {
    const w = await h.newWorld();
    await prepare(w);
    const { books, queue } = await bootBooks(h, w);
    const result = await books.startTrial({ expectedVersion: 1 }, 'trial-ready');
    expect(result).toMatchObject({ state: 'trial', currentGeneration: 1 });
    expect(result.runningRunId).toBeTruthy();
    const [run] = await withTx(h.db, w.scope, systemActor('books-test'), (tx) =>
      tx.select().from(postingRuns).where(scoped(w.scope).where(postingRuns)),
    );
    expect(run).toMatchObject({ id: result.runningRunId, status: 'running', generation: 1 });
    expect(queue.add).toHaveBeenCalledWith(
      'gl.rebuild.run',
      { ...w.scope, postingRunId: result.runningRunId },
      expect.objectContaining({ jobId: `gl.rebuild.run-${result.runningRunId}` }),
    );
  });

  it('B5 rebuild refuses outside trial and while running', async () => {
    const setupWorld = await h.newWorld();
    const setupBooks = await bootBooks(h, setupWorld);
    await expect(
      setupBooks.books.startRebuild({ expectedVersion: 1 }, 'rebuild-setup'),
    ).rejects.toSatisfy((error: unknown) => errorCode(error) === 'books_not_trial');

    const trialWorld = await h.newWorld();
    await h.seedBooks(trialWorld);
    const trialBooks = await bootBooks(h, trialWorld);
    await addRun(h, trialWorld, { generation: 1 });
    await expect(
      trialBooks.books.startRebuild({ expectedVersion: 1 }, 'rebuild-running'),
    ).rejects.toSatisfy((error: unknown) => errorCode(error) === 'rebuild_running');
  });

  it('B6 rebuild after a failed run takes a new generation number', async () => {
    const w = await h.newWorld();
    await h.seedBooks(w, { generation: 1 });
    await addRun(h, w, { generation: 2, status: 'failed' });
    const { books } = await bootBooks(h, w);
    const run = await books.startRebuild({ expectedVersion: 1 }, 'rebuild-after-failure');
    expect(run.generation).toBe(3);
  });
});
