import { randomUUID } from 'node:crypto';

import {
  glAccountLinks,
  glAccountRoles,
  glAccounts,
  journalLines,
  journals,
  postingEvents,
  postingExceptions,
  scoped,
  vendorBills,
} from '@bos/db';
import { and, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { systemActor, withTx } from '../../../platform/db/tx';
import { SUPPLY_GOODS_RECEIPT_CONFIRMED } from '@bos/contracts';
import { PostingGateRegistry } from '../engine/posting-gate.registry';
import { BooksTieOuts } from './books-tie-outs';
import { createLoaderHarness, type LoaderHarness, type World } from '../loaders/test/harness';

let h: LoaderHarness;
let booksTieOuts: BooksTieOuts;

beforeAll(async () => {
  h = await createLoaderHarness(drizzle);
  const gates = h.moduleRef.get(PostingGateRegistry);
  gates.register({ owner: 'supply', postsFrom: () => Promise.resolve(null) });
  booksTieOuts = new BooksTieOuts(h.tieOutRegistry, h.poster, gates);
  booksTieOuts.onModuleInit();
});

afterAll(async () => {
  await h?.stop();
});

async function addEvent(
  w: World,
  input: { event: string; sourceType: string; accountingDate: string },
): Promise<{ id: string; sourceId: string; sourceType: string }> {
  const sourceId = randomUUID();
  const [row] = await withTx(h.db, w.scope, systemActor('books-tie-outs-test'), (tx) =>
    tx
      .insert(postingEvents)
      .values({
        ...w.scope,
        sourceType: input.sourceType,
        sourceId,
        event: input.event,
        schemaVersion: 2,
        accountingDate: input.accountingDate,
        payload: {},
        createdBy: w.user.id,
      })
      .returning({ id: postingEvents.id }),
  );
  if (!row) throw new Error('posting event was not created');
  return { id: row.id, sourceId, sourceType: input.sourceType };
}

async function exception(
  w: World,
  eventId: string,
  status: 'open' | 'ignored_with_reason',
): Promise<void> {
  await withTx(h.db, w.scope, systemActor('books-tie-outs-test'), async (tx) => {
    await tx.insert(postingExceptions).values({
      ...w.scope,
      postingEventId: eventId,
      generation: 1,
      code: 'NO_RULE',
      detail: {
        eventType: 'invoice_issued',
        ...(status === 'ignored_with_reason' ? { nothingToPost: 'true' } : {}),
      },
      status,
      attempts: 1,
      ...(status === 'ignored_with_reason'
        ? { reason: 'No accounting entry is needed', resolvedBy: w.user.id, resolvedAt: new Date() }
        : {}),
    });
  });
}

async function manualJournal(
  w: World,
  eventId: string,
  debitAccountId: string,
  creditAccountId: string,
  amount: string,
  accountingDate: string,
): Promise<void> {
  await withTx(h.db, w.scope, systemActor('books-tie-outs-test'), async (tx) => {
    const [event] = await tx
      .select({ sourceType: postingEvents.sourceType, sourceId: postingEvents.sourceId })
      .from(postingEvents)
      .where(scoped(w.scope).where(postingEvents, eq(postingEvents.id, eventId)));
    if (!event) throw new Error('posting event was not found');
    const [journal] = await tx
      .insert(journals)
      .values({
        ...w.scope,
        generation: 1,
        postingEventId: eventId,
        accountingDate,
        documentDate: accountingDate,
        journalType: 'system',
        sourceType: event.sourceType,
        sourceId: event.sourceId,
        totalNpr: amount,
      })
      .returning({ id: journals.id });
    if (!journal) throw new Error('journal was not created');
    await tx.insert(journalLines).values([
      {
        ...w.scope,
        journalId: journal.id,
        lineNo: 1,
        glAccountId: debitAccountId,
        debitNpr: amount,
        creditNpr: '0.00',
        currency: 'NPR',
        amount,
        fxRate: '1.000000',
        accountingDate,
        generation: 1,
      },
      {
        ...w.scope,
        journalId: journal.id,
        lineNo: 2,
        glAccountId: creditAccountId,
        debitNpr: '0.00',
        creditNpr: amount,
        currency: 'NPR',
        amount,
        fxRate: '1.000000',
        accountingDate,
        generation: 1,
      },
    ]);
  });
}

async function check(key: 'T1' | 'T10' | 'T12', w: World, asOf = '2026-12-31') {
  const registered = h.tieOutRegistry.get(key);
  if (!registered) throw new Error(`${key} was not registered`);
  return withTx(h.db, w.scope, systemActor('books-tie-outs-test'), (tx) =>
    registered.run(tx, w.scope, asOf),
  );
}

describe('Books tie-outs', () => {
  it('T1a coverage counts journals, open and nothing-to-post exceptions', async () => {
    const w = await h.newWorld();
    await h.seedBooks(w, { booksStartDate: '2026-01-01' });
    const posted = await h.issueInvoice(w, {
      issueDate: '2026-08-20',
      lines: [{ supplyKind: 'service', taxable: '1.00', vat: '0.00' }],
    });
    const open = await addEvent(w, {
      event: 'invoice_issued',
      sourceType: 'tax_invoice',
      accountingDate: '2026-08-20',
    });
    const offset = await addEvent(w, {
      event: 'allocation',
      sourceType: 'allocation',
      accountingDate: '2026-08-20',
    });
    const [accounts] = await withTx(h.db, w.scope, systemActor('books-tie-outs-test'), (tx) =>
      tx
        .select({ debit: glAccountRoles.glAccountId })
        .from(glAccountRoles)
        .where(scoped(w.scope).where(glAccountRoles, eq(glAccountRoles.roleKey, 'ar_control'))),
    );
    const [credit] = await withTx(h.db, w.scope, systemActor('books-tie-outs-test'), (tx) =>
      tx
        .select({ credit: glAccountRoles.glAccountId })
        .from(glAccountRoles)
        .where(
          scoped(w.scope).where(glAccountRoles, eq(glAccountRoles.roleKey, 'revenue_services')),
        ),
    );
    if (!accounts || !credit) throw new Error('test accounts were not seeded');
    await manualJournal(w, posted.eventId, accounts.debit, credit.credit, '1.00', '2026-08-20');
    await exception(w, open.id, 'open');
    await exception(w, offset.id, 'ignored_with_reason');

    const result = await check('T1', w);
    expect(result).toMatchObject({ left: '3.00', right: '3.00', explainedBy: null });
  });

  it('T1b coverage counts an unposted event as missing', async () => {
    const w = await h.newWorld();
    await h.seedBooks(w, { booksStartDate: '2026-01-01' });
    const posted = await h.issueInvoice(w, {
      issueDate: '2026-08-20',
      lines: [{ supplyKind: 'service', taxable: '1.00', vat: '0.00' }],
    });
    const unposted = await addEvent(w, {
      event: 'invoice_issued',
      sourceType: 'tax_invoice',
      accountingDate: '2026-08-20',
    });
    const [debit] = await withTx(h.db, w.scope, systemActor('books-tie-outs-test'), (tx) =>
      tx
        .select({ id: glAccountRoles.glAccountId })
        .from(glAccountRoles)
        .where(scoped(w.scope).where(glAccountRoles, eq(glAccountRoles.roleKey, 'ar_control'))),
    );
    const [credit] = await withTx(h.db, w.scope, systemActor('books-tie-outs-test'), (tx) =>
      tx
        .select({ id: glAccountRoles.glAccountId })
        .from(glAccountRoles)
        .where(
          scoped(w.scope).where(glAccountRoles, eq(glAccountRoles.roleKey, 'revenue_services')),
        ),
    );
    if (!debit || !credit) throw new Error('test accounts were not seeded');
    await manualJournal(w, posted.eventId, debit.id, credit.id, '1.00', '2026-08-20');

    const result = await check('T1', w);
    expect(result).toMatchObject({ left: '2.00', right: '1.00', explainedBy: null });
    expect(unposted.id).toBeTruthy();
  });

  it('T1c coverage leaves out gated and early events', async () => {
    const w = await h.newWorld();
    await h.seedBooks(w, { booksStartDate: '2026-01-01' });
    await addEvent(w, {
      event: SUPPLY_GOODS_RECEIPT_CONFIRMED,
      sourceType: 'receipt',
      accountingDate: '2026-08-20',
    });
    await addEvent(w, {
      event: 'invoice_issued',
      sourceType: 'tax_invoice',
      accountingDate: '2025-12-31',
    });

    const result = await check('T1', w);
    expect(result).toMatchObject({ left: '0.00', right: '0.00', explainedBy: null });
  });

  it('T10a a paid bill with an open amount is wrong', async () => {
    const w = await h.newWorld();
    await h.seedBooks(w);
    const bill = await h.approveBill(w, {
      invoiceDate: '2026-08-20',
      lines: [{ net: '100.00', vat: '0.00' }],
    });
    await withTx(h.db, w.scope, systemActor('books-tie-outs-test'), (tx) =>
      tx
        .update(vendorBills)
        .set({ status: 'paid' })
        .where(scoped(w.scope).where(vendorBills, eq(vendorBills.id, bill.billId))),
    );

    expect(await check('T10', w)).toMatchObject({ left: '1.00', right: '0.00' });
  });

  it('T10b statuses that match give zero', async () => {
    const w = await h.newWorld();
    await h.seedBooks(w);
    await h.approveBill(w, {
      invoiceDate: '2026-08-20',
      lines: [{ net: '100.00', vat: '0.00' }],
    });

    expect(await check('T10', w)).toMatchObject({ left: '0.00', right: '0.00' });
  });
  it('T12a an example account with a balance fails hygiene', async () => {
    const w = await h.newWorld();
    await h.seedBooks(w);
    const [link] = await withTx(h.db, w.scope, systemActor('books-tie-outs-test'), (tx) =>
      tx
        .select({ glAccountId: glAccountLinks.glAccountId })
        .from(glAccountLinks)
        .where(
          scoped(w.scope).where(
            glAccountLinks,
            and(
              eq(glAccountLinks.ownerType, 'expense_account'),
              eq(glAccountLinks.ownerId, w.expenseAccountId),
            ),
          ),
        ),
    );
    if (!link) throw new Error('expense account link was not seeded');
    await withTx(h.db, w.scope, systemActor('books-tie-outs-test'), (tx) =>
      tx
        .update(glAccounts)
        .set({ isExample: true, updatedAt: new Date() })
        .where(scoped(w.scope).where(glAccounts, eq(glAccounts.id, link.glAccountId))),
    );
    const bill = await h.approveBill(w, {
      invoiceDate: '2026-08-20',
      lines: [{ net: '100.00', vat: '0.00' }],
    });
    expect(await h.poster.postOne(w.scope, bill.eventId)).toBe('posted');

    expect(await check('T12', w)).toMatchObject({ left: '100.00', right: '0.00' });
  });

  it('T12b rounding inside tolerance passes', async () => {
    const w = await h.newWorld();
    await h.seedBooks(w);
    const event = await addEvent(w, {
      event: 'invoice_issued',
      sourceType: 'tax_invoice',
      accountingDate: '2026-08-20',
    });
    const [rounding] = await withTx(h.db, w.scope, systemActor('books-tie-outs-test'), (tx) =>
      tx
        .select({ id: glAccountRoles.glAccountId })
        .from(glAccountRoles)
        .where(scoped(w.scope).where(glAccountRoles, eq(glAccountRoles.roleKey, 'rounding'))),
    );
    const [revenue] = await withTx(h.db, w.scope, systemActor('books-tie-outs-test'), (tx) =>
      tx
        .select({ id: glAccountRoles.glAccountId })
        .from(glAccountRoles)
        .where(scoped(w.scope).where(glAccountRoles, eq(glAccountRoles.roleKey, 'revenue_goods'))),
    );
    if (!rounding || !revenue) throw new Error('test accounts were not seeded');
    await withTx(h.db, w.scope, systemActor('books-tie-outs-test'), async (tx) => {
      const [journal] = await tx
        .insert(journals)
        .values({
          ...w.scope,
          generation: 1,
          postingEventId: event.id,
          accountingDate: '2026-08-20',
          documentDate: '2026-08-20',
          journalType: 'system',
          sourceType: event.sourceType,
          sourceId: event.sourceId,
          totalNpr: '0.01',
        })
        .returning({ id: journals.id });
      if (!journal) throw new Error('journal was not created');
      await tx.insert(journalLines).values([
        {
          ...w.scope,
          journalId: journal.id,
          lineNo: 1,
          glAccountId: rounding.id,
          debitNpr: '0.01',
          creditNpr: '0.00',
          currency: 'NPR',
          amount: '0.00',
          fxRate: '1.000000',
          componentKey: 'rounding',
          accountingDate: '2026-08-20',
          generation: 1,
        },
        {
          ...w.scope,
          journalId: journal.id,
          lineNo: 2,
          glAccountId: revenue.id,
          debitNpr: '0.00',
          creditNpr: '0.01',
          currency: 'NPR',
          amount: '0.01',
          fxRate: '1.000000',
          accountingDate: '2026-08-20',
          generation: 1,
        },
      ]);
    });

    expect(await check('T12', w)).toMatchObject({ left: '0.00', right: '0.00' });
  });
});
