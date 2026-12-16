import { randomUUID } from 'node:crypto';

import { and, desc, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { OPEN_BOOKS_CONFIRM_TEXT } from '@bos/contracts';
import {
  documents,
  glAccountLinks,
  glAccountRoles,
  glAccounts,
  glBooks,
  journals,
  numberSeries,
  postingEvents,
  postingExceptions,
  postingRuleSets,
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

async function finishCleanRun(w: World) {
  const { rebuild } = await bootBooks(h, w);
  const [run] = await withTx(h.db, w.scope, systemActor('books-test'), (tx) =>
    tx
      .insert(postingRuns)
      .values({
        ...w.scope,
        kind: 'rebuild',
        generation: 1,
        startedBy: w.user.id,
      })
      .returning(),
  );
  if (!run) throw new Error('test run was not created');
  await rebuild.run(w.scope, run.id);
}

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
  if (!finished) throw new Error('posting run was not found');
  return finished;
}

function responseCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('getResponse' in error)) return undefined;
  const response = (error as { getResponse(): unknown }).getResponse();
  if (typeof response !== 'object' || response === null || !('code' in response)) return undefined;
  return String(response.code);
}

function hasExampleAccount(error: unknown, code: string): boolean {
  if (typeof error !== 'object' || error === null || !('getResponse' in error)) return false;
  const response = (error as { getResponse(): unknown }).getResponse();
  if (typeof response !== 'object' || response === null || !('details' in response)) return false;
  const details = response.details;
  return (
    typeof details === 'object' &&
    details !== null &&
    'exampleAccounts' in details &&
    typeof details.exampleAccounts === 'string' &&
    details.exampleAccounts.includes(code)
  );
}

async function open(w: World, expectedVersion = 1) {
  const { books } = await bootBooks(h, w);
  return books.open(
    { expectedVersion, confirmText: OPEN_BOOKS_CONFIRM_TEXT },
    `open-books-${randomUUID()}`,
  );
}

async function recordSignoffs(w: World, excludedChartIds: string[] = []) {
  const { signoffs } = await bootBooks(h, w);
  const chartIds = await withTx(h.db, w.scope, systemActor('books-test'), async (tx) => {
    const rows = await tx
      .select({ id: glAccounts.id })
      .from(glAccounts)
      .where(scoped(w.scope).where(glAccounts));
    return rows.map(({ id }) => id).filter((id) => !excludedChartIds.includes(id));
  });
  const [ruleSet] = await withTx(h.db, w.scope, systemActor('books-test'), (tx) =>
    tx
      .select({ id: postingRuleSets.id })
      .from(postingRuleSets)
      .where(and(scoped(w.scope).where(postingRuleSets), eq(postingRuleSets.status, 'active')))
      .orderBy(desc(postingRuleSets.effectiveFrom))
      .limit(1),
  );
  if (chartIds.length === 0 || !ruleSet)
    throw new Error('example configuration was not available to sign off');

  const chartDocument = await withTx(h.db, w.scope, systemActor('books-test'), async (tx) => {
    const [row] = await tx
      .insert(documents)
      .values({
        ...w.scope,
        ownerType: 'adviser_signoff',
        ownerId: w.scope.organizationId,
        createdBy: w.user.id,
      })
      .returning({ id: documents.id });
    if (!row) throw new Error('chart sign-off document was not created');
    return row.id;
  });
  await signoffs.record(
    {
      area: 'chart',
      adviserName: 'Asha Accountant',
      firm: 'Himal Audit',
      signedOn: '2026-12-01',
      documentId: chartDocument,
      covers: [{ table: 'gl_accounts', ids: chartIds }],
    },
    `chart-signoff-${randomUUID()}`,
  );

  const ruleDocument = await withTx(h.db, w.scope, systemActor('books-test'), async (tx) => {
    const [row] = await tx
      .insert(documents)
      .values({
        ...w.scope,
        ownerType: 'adviser_signoff',
        ownerId: w.scope.organizationId,
        createdBy: w.user.id,
      })
      .returning({ id: documents.id });
    if (!row) throw new Error('posting-rule sign-off document was not created');
    return row.id;
  });
  await signoffs.record(
    {
      area: 'posting_rules',
      adviserName: 'Asha Accountant',
      firm: 'Himal Audit',
      signedOn: '2026-12-01',
      documentId: ruleDocument,
      covers: [{ table: 'posting_rule_sets', ids: [ruleSet.id] }],
    },
    `rules-signoff-${randomUUID()}`,
  );
}

async function runGoLive(w: World) {
  const { books, rebuild } = await bootBooks(h, w);
  const [row] = await withTx(h.db, w.scope, systemActor('books-test'), (tx) =>
    tx.select({ version: glBooks.version }).from(glBooks).where(scoped(w.scope).where(glBooks)),
  );
  if (!row) throw new Error('books row was not found');
  const run = await books.open(
    { expectedVersion: row.version, confirmText: OPEN_BOOKS_CONFIRM_TEXT },
    `open-books-${randomUUID()}`,
  );
  await rebuild.run(w.scope, run.id);
  return run;
}

describe('Books go-live preconditions', () => {
  it('G1 refuses open books with an open exception', async () => {
    const w = await h.newWorld();
    await h.seedBooks(w, { generation: 1, booksStartDate: '2026-01-01' });
    const invoice = await h.issueInvoice(w, {
      issueDate: '2026-08-20',
      lines: [{ supplyKind: 'service', taxable: '1.00', vat: '0.13' }],
    });
    await finishCleanRun(w);
    const [event] = await withTx(h.db, w.scope, systemActor('books-test'), (tx) =>
      tx
        .insert(postingEvents)
        .values({
          ...w.scope,
          sourceType: 'tax_invoice',
          sourceId: randomUUID(),
          event: 'invoice_issued',
          payload: {},
          schemaVersion: 2,
          accountingDate: '2026-08-21',
          createdBy: w.user.id,
        })
        .returning({ id: postingEvents.id }),
    );
    if (!event) throw new Error('test posting event was not created');
    await withTx(h.db, w.scope, systemActor('books-test'), (tx) =>
      tx.insert(postingExceptions).values({
        ...w.scope,
        postingEventId: event.id,
        generation: 1,
        code: 'NO_RULE',
        detail: { eventType: 'invoice_issued' },
        status: 'open',
      }),
    );
    await expect(open(w)).rejects.toSatisfy(
      (error: unknown) => responseCode(error) === 'books_not_clean',
    );
    expect(invoice.eventId).toBeTruthy();
  });

  it('G2 refuses open books when an example account has a balance', async () => {
    const w = await h.newWorld();
    await h.seedBooks(w, { generation: 1, booksStartDate: '2026-01-01' });
    const [expenseLink] = await withTx(h.db, w.scope, systemActor('books-test'), (tx) =>
      tx
        .select({ glAccountId: glAccountLinks.glAccountId })
        .from(glAccountLinks)
        .where(
          and(
            scoped(w.scope).where(glAccountLinks),
            eq(glAccountLinks.ownerType, 'expense_account'),
            eq(glAccountLinks.ownerId, w.expenseAccountId),
            eq(glAccountLinks.purpose, 'expense'),
          ),
        ),
    );
    if (!expenseLink) throw new Error('expense account link was not seeded');
    const [expenseAccount] = await withTx(h.db, w.scope, systemActor('books-test'), (tx) =>
      tx
        .select({ code: glAccounts.code })
        .from(glAccounts)
        .where(scoped(w.scope).where(glAccounts, eq(glAccounts.id, expenseLink.glAccountId))),
    );
    if (!expenseAccount) throw new Error('expense account was not found');
    await finishCleanRun(w);
    await withTx(h.db, w.scope, systemActor('books-test'), (tx) =>
      tx
        .update(glAccounts)
        .set({ isExample: true })
        .where(scoped(w.scope).where(glAccounts, eq(glAccounts.id, expenseLink.glAccountId))),
    );
    const billEvent = await h.approveBill(w, {
      invoiceDate: '2026-08-20',
      lines: [{ net: '10.00', vat: '0.00', accountId: w.expenseAccountId }],
    });
    expect(await h.poster.postOne(w.scope, billEvent.eventId)).toBe('posted');
    await recordSignoffs(w, [expenseLink.glAccountId]);

    await expect(open(w)).rejects.toSatisfy(
      (error: unknown) =>
        responseCode(error) === 'books_example_config' &&
        hasExampleAccount(error, expenseAccount.code),
    );
  });

  it('G3 refuses without chart and posting-rule sign-offs', async () => {
    const w = await h.newWorld();
    await h.seedBooks(w, { generation: 1, booksStartDate: '2026-01-01' });
    await finishCleanRun(w);
    const { books } = await bootBooks(h, w);
    await expect(
      books.open(
        { expectedVersion: 1, confirmText: OPEN_BOOKS_CONFIRM_TEXT },
        'open-without-signoffs',
      ),
    ).rejects.toMatchObject({
      response: {
        code: 'books_example_config',
        details: { missingSignoffs: 'chart,posting_rules' },
      },
    });
  });

  it('G6 requires a books start date before opening', async () => {
    const w = await h.newWorld();
    await h.seedBooks(w, { generation: 1, booksStartDate: null });
    await expect(open(w)).rejects.toSatisfy(
      (error: unknown) => responseCode(error) === 'books_start_date_missing',
    );
  });

  it('G4 go-live numbers journals gap-free in accounting-date order', async () => {
    const w = await h.newWorld();
    await h.seedBooks(w, { generation: 1, booksStartDate: '2026-01-01' });
    for (const date of ['2026-11-20', '2026-11-05', '2026-11-12']) {
      await h.issueInvoice(w, {
        issueDate: date,
        lines: [{ supplyKind: 'service', taxable: '1.00', vat: '0.13' }],
      });
    }
    await finishCleanRun(w);
    await recordSignoffs(w);
    const run = await runGoLive(w);
    const [books] = await withTx(h.db, w.scope, systemActor('books-test'), (tx) =>
      tx.select().from(glBooks).where(scoped(w.scope).where(glBooks)),
    );
    const rows = await withTx(h.db, w.scope, systemActor('books-test'), (tx) =>
      tx
        .select({
          number: journals.number,
          seq: journals.seq,
          date: journals.accountingDate,
          fiscalYear: journals.fiscalYear,
        })
        .from(journals)
        .where(and(scoped(w.scope).where(journals), eq(journals.generation, run.generation)))
        .orderBy(journals.accountingDate),
    );
    expect(books).toMatchObject({ state: 'live', openedBy: w.user.id });
    expect(rows.map((row) => row.date)).toEqual(['2026-11-05', '2026-11-12', '2026-11-20']);
    expect(rows.map((row) => row.seq)).toEqual([1, 2, 3]);
    expect(rows.map((row) => row.number)).toEqual(
      rows.map((row, index) => `JV-${row.fiscalYear}-${String(index + 1).padStart(5, '0')}`),
    );
  });

  it('G5 a go-live that is not clean changes neither the current generation nor JV numbering', async () => {
    const w = await h.newWorld();
    await h.seedBooks(w, { generation: 1, booksStartDate: '2026-01-01' });
    await h.issueInvoice(w, {
      issueDate: '2026-11-20',
      lines: [{ supplyKind: 'service', taxable: '1.00', vat: '0.13' }],
    });
    await finishCleanRun(w);
    await recordSignoffs(w);
    const [arRole] = await withTx(h.db, w.scope, systemActor('books-test'), (tx) =>
      tx
        .select({ accountId: glAccountRoles.glAccountId })
        .from(glAccountRoles)
        .where(
          and(scoped(w.scope).where(glAccountRoles), eq(glAccountRoles.roleKey, 'ar_control')),
        ),
    );
    if (!arRole) throw new Error('receivables control account was not seeded');
    await withTx(h.db, w.scope, systemActor('books-test'), (tx) =>
      tx
        .update(glAccounts)
        .set({ status: 'retired', retiredAt: new Date() })
        .where(scoped(w.scope).where(glAccounts, eq(glAccounts.id, arRole.accountId))),
    );

    const run = await runGoLive(w);
    const [books] = await withTx(h.db, w.scope, systemActor('books-test'), (tx) =>
      tx.select().from(glBooks).where(scoped(w.scope).where(glBooks)),
    );
    const [journalsInGoLive] = await withTx(h.db, w.scope, systemActor('books-test'), (tx) =>
      tx
        .select({ total: journals.id })
        .from(journals)
        .where(and(scoped(w.scope).where(journals), eq(journals.generation, run.generation)))
        .limit(1),
    );
    const [numbering] = await withTx(h.db, w.scope, systemActor('books-test'), (tx) =>
      tx
        .select({ nextValue: numberSeries.nextValue })
        .from(numberSeries)
        .where(and(scoped(w.scope).where(numberSeries), eq(numberSeries.key, 'JV'))),
    );
    expect(books).toMatchObject({ state: 'trial', currentGeneration: 1 });
    expect(journalsInGoLive).toBeUndefined();
    expect(numbering).toBeUndefined();
  });

  it('G7 an ignored exception does not stop go-live and is carried to the live generation', async () => {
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
          accountingDate: '2026-11-20',
          payload: {
            eventType: 'finance.manual_journal.posted',
            sourceType: 'manual_journal',
            sourceId,
            accountingDate: '2026-11-20',
            documentDate: '2026-11-20',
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
    if (!exception) throw new Error('no-rule exception was not created');
    const { exceptions } = await bootBooks(h, w);
    await exceptions.ignore(
      exception.id,
      { expectedVersion: exception.attempts, reason: 'Reviewed by Finance' },
      `ignore-${randomUUID()}`,
    );
    expect((await runGeneration(w, 2)).status).toBe('clean');
    await recordSignoffs(w);
    const run = await runGoLive(w);

    const [carried] = await withTx(h.db, w.scope, systemActor('books-test'), (tx) =>
      tx
        .select()
        .from(postingExceptions)
        .where(
          and(
            scoped(w.scope).where(postingExceptions),
            eq(postingExceptions.postingEventId, event.id),
            eq(postingExceptions.generation, run.generation),
          ),
        ),
    );
    const [journal] = await withTx(h.db, w.scope, systemActor('books-test'), (tx) =>
      tx
        .select({ id: journals.id })
        .from(journals)
        .where(
          and(
            scoped(w.scope).where(journals),
            eq(journals.postingEventId, event.id),
            eq(journals.generation, run.generation),
          ),
        ),
    );
    const [books] = await withTx(h.db, w.scope, systemActor('books-test'), (tx) =>
      tx.select().from(glBooks).where(scoped(w.scope).where(glBooks)),
    );
    expect(books?.state).toBe('live');
    expect(carried).toMatchObject({
      status: 'ignored_with_reason',
      reason: 'Reviewed by Finance',
      resolvedBy: w.user.id,
    });
    expect(journal).toBeUndefined();
  });

  it('the service never skips trial, even though the database trigger allows setup to live', async () => {
    const w = await h.newWorld();
    await expect(open(w)).rejects.toSatisfy(
      (error: unknown) => responseCode(error) === 'books_not_trial',
    );
    const [row] = await withTx(h.db, w.scope, systemActor('books-test'), (tx) =>
      tx.select().from(postingRuns).where(scoped(w.scope).where(postingRuns)),
    );
    expect(row).toBeUndefined();
  });
});
