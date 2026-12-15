import { randomUUID } from 'node:crypto';

import { OpeningStatusDtoSchema } from '@bos/contracts';
import {
  glAccounts,
  glAccountLinks,
  glBooks,
  manualJournalLines,
  manualJournals,
  openItemAllocations,
  openItems,
  openingItemImports,
  parties,
  postingEvents,
} from '@bos/db';
import { drizzle } from 'drizzle-orm/node-postgres';
import { and, eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { TenantRunner } from '../../../platform/db/tenant-run';
import { READ_ONLY, systemActor, withTx } from '../../../platform/db/tx';
import { AuditService } from '../../../platform/audit/audit.service';
import type { GlManualJournalsService } from '../manual-journals/gl-manual-journals.service';
import { GlPostSweeper } from '../engine/gl-post.sweeper';
import { PostingGateRegistry } from '../engine/posting-gate.registry';
import { BooksTieOuts } from '../books/books-tie-outs';
import { createLoaderHarness, type LoaderHarness, type World } from '../loaders/test/harness';
import { manualJournalPostingEvent } from '../manual-journals/gl-manual-journals.rules';
import { GlOpeningService } from './gl-opening.service';

let h: LoaderHarness;

beforeAll(async () => {
  h = await createLoaderHarness(drizzle);
  new BooksTieOuts(h.tieOutRegistry, h.poster, h.moduleRef.get(PostingGateRegistry)).onModuleInit();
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

async function setStart(w: World, booksStartDate: string | null) {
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
      const [event] = await tx
        .insert(postingEvents)
        .values({
          ...w.scope,
          event: 'invoice_issued',
          schemaVersion: 2,
          sourceType: 'tax_invoice',
          sourceId: randomUUID(),
          accountingDate: '2026-07-16',
          payload: {},
          createdBy: w.user.id,
        })
        .returning({ id: postingEvents.id });
      if (!event) throw new Error('ordinary test event was not created');
      return event.id;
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

describe('opening import service', () => {
  let currentWorld: World;
  let now: Date;
  const caller = {
    current: () => ({ scope: currentWorld.scope, actor: currentWorld.user }),
  };

  const service = (journals = {} as GlManualJournalsService) =>
    new GlOpeningService(
      h.db,
      caller as never,
      new AuditService(h.db),
      h.ledger,
      journals,
      () => now,
    );

  async function prepareWorld() {
    currentWorld = await h.newWorld();
    await h.seedBooks(currentWorld, { booksStartDate: '2026-07-17' });
    now = new Date('2026-08-01T12:00:00+05:45');
    return currentWorld;
  }

  async function prepareUnstartedWorld() {
    currentWorld = await h.newWorld();
    await h.seedBooks(currentWorld, { booksStartDate: null });
    now = new Date('2026-08-01T12:00:00+05:45');
    return currentWorld;
  }

  async function partyCodes(w: World) {
    return withTx(
      h.db,
      w.scope,
      w.user,
      async (tx) => {
        const rows = await tx
          .select({ id: parties.id, code: parties.code })
          .from(parties)
          .where(
            and(
              eq(parties.tenantId, w.scope.tenantId),
              inArray(parties.id, [w.customerId, w.vendorId]),
            ),
          );
        return new Map(rows.map((row) => [row.id, row.code!]));
      },
      READ_ONLY,
    );
  }

  const csv = (rows: readonly string[]) =>
    [
      'side,party_code,document_number,document_date,due_date,currency,amount,fx_rate',
      ...rows,
    ].join('\n');

  it('I1 marks invalid rows with their reasons and stores a preview', async () => {
    const w = await prepareWorld();
    const codes = await partyCodes(w);
    const preview = await service().preview(
      'opening.csv',
      csv([
        `receivable,${codes.get(w.customerId)},INV-1,2026-06-01,,NPR,1000.00,`,
        `payable,${codes.get(w.customerId)},BILL-1,2026-06-02,,NPR,500.00,`,
      ]),
    );

    expect(preview).toMatchObject({
      status: 'previewed',
      rowCount: 2,
      validCount: 1,
      errorCount: 1,
    });
    expect(preview.rows[0]).toMatchObject({ status: 'valid', amountNpr: '1000.00', fxRate: '1' });
    expect(preview.rows[1]).toMatchObject({
      status: 'error',
      errors: [`${codes.get(w.customerId)} is not a vendor`],
    });
    await expect(
      withTx(
        h.db,
        w.scope,
        w.user,
        async (tx) =>
          tx
            .select({ id: openingItemImports.id })
            .from(openingItemImports)
            .where(eq(openingItemImports.id, preview.id)),
        READ_ONLY,
      ),
    ).resolves.toHaveLength(1);
  });

  it('I2 rejects a wrong header and more than 2000 rows without creating a batch', async () => {
    const w = await prepareWorld();
    const opening = service();
    await expect(opening.preview('bad.csv', 'side,party,amount\n')).rejects.toMatchObject({
      code: 'opening_file_invalid',
      message: expect.stringContaining('The first row must be:'),
    });
    const row = 'receivable,C-001,INV-1,2026-06-01,,NPR,1.00,';
    await expect(
      opening.preview('too-many.csv', csv(Array.from({ length: 2001 }, () => row))),
    ).rejects.toMatchObject({
      code: 'opening_file_invalid',
      message: 'A file holds at most 2000 rows',
    });
    await expect(
      withTx(
        h.db,
        w.scope,
        w.user,
        async (tx) =>
          tx
            .select({ id: openingItemImports.id })
            .from(openingItemImports)
            .where(
              and(
                eq(openingItemImports.tenantId, w.scope.tenantId),
                eq(openingItemImports.organizationId, w.scope.organizationId),
              ),
            ),
        READ_ONLY,
      ),
    ).resolves.toHaveLength(0);
  });

  it('I3 marks duplicate rows in the file and in a previously committed batch', async () => {
    await prepareWorld();
    const codes = await partyCodes(currentWorld);
    const opening = service();
    const repeated = await opening.preview(
      'repeated.csv',
      csv([
        `receivable,${codes.get(currentWorld.customerId)},INV-1,2026-06-01,,NPR,100.00,`,
        `receivable,${codes.get(currentWorld.customerId)},INV-1,2026-06-01,,NPR,100.00,`,
      ]),
    );
    expect(repeated.rows.map((row) => [row.status, row.errors])).toEqual([
      ['valid', []],
      ['duplicate', ['Also on line 2']],
    ]);

    const committed = await opening.preview(
      'committed.csv',
      csv([`receivable,${codes.get(currentWorld.customerId)},INV-2,2026-06-01,,NPR,100.00,`]),
    );
    await opening.commit(committed.id);
    const replay = await opening.preview(
      'replay.csv',
      csv([`receivable,${codes.get(currentWorld.customerId)},INV-2,2026-06-01,,NPR,100.00,`]),
    );
    expect(replay.rows[0]).toMatchObject({ status: 'duplicate', errors: ['Already imported'] });
  });

  it('refuses a foreign import id while the owning tenant can read and commit it', async () => {
    const tenantA = await prepareWorld();
    const codes = await partyCodes(tenantA);
    const opening = service();
    const preview = await opening.preview(
      'tenant-a.csv',
      csv([`receivable,${codes.get(tenantA.customerId)},INV-A,2026-06-01,,NPR,100.00,`]),
    );
    const tenantB = await h.newWorld();
    await h.seedBooks(tenantB, { booksStartDate: '2026-07-17' });
    currentWorld = tenantB;

    await expect(opening.getImport(preview.id)).rejects.toMatchObject({ status: 404 });
    await expect(opening.commit(preview.id)).rejects.toMatchObject({ status: 404 });

    currentWorld = tenantA;
    await expect(opening.getImport(preview.id)).resolves.toMatchObject({ id: preview.id });
    await expect(opening.commit(preview.id)).resolves.toMatchObject({
      id: preview.id,
      status: 'committed',
    });
  });

  it('I5 refuses to commit a batch that has row errors', async () => {
    const w = await prepareWorld();
    const codes = await partyCodes(w);
    const opening = service();
    const preview = await opening.preview(
      'errors.csv',
      csv([
        `receivable,${codes.get(w.customerId)},INV-1,2026-06-01,,NPR,100.00,`,
        `payable,${codes.get(w.customerId)},BILL-1,2026-06-02,,NPR,500.00,`,
      ]),
    );
    await expect(opening.commit(preview.id)).rejects.toMatchObject({
      code: 'opening_import_has_errors',
      message: 'Fix the rows with errors before you import',
    });
    await expect(
      withTx(
        h.db,
        w.scope,
        w.user,
        async (tx) =>
          tx
            .select({ id: openItems.id })
            .from(openItems)
            .where(
              and(
                eq(openItems.tenantId, w.scope.tenantId),
                eq(openItems.organizationId, w.scope.organizationId),
              ),
            ),
        READ_ONLY,
      ),
    ).resolves.toHaveLength(0);
  });

  it('I7 refuses preview without a start date and after go-live', async () => {
    let w = await h.newWorld();
    await h.seedBooks(w, { booksStartDate: null });
    currentWorld = w;
    now = new Date('2026-08-01T12:00:00+05:45');
    await expect(service().preview('opening.csv', csv([]))).rejects.toMatchObject({
      response: { code: 'books_start_date_missing' },
    });

    w = await h.newWorld();
    await h.seedBooks(w, { state: 'live', booksStartDate: '2026-07-17' });
    currentWorld = w;
    await expect(service().preview('opening.csv', csv([]))).rejects.toMatchObject({
      response: { code: 'books_live' },
    });
  });

  it('I10 creates the opening journal on the day before the start', async () => {
    const w = await prepareWorld();
    const accounts = await withTx(
      h.db,
      w.scope,
      w.user,
      async (tx) =>
        tx
          .select({ id: glAccounts.id, code: glAccounts.code })
          .from(glAccounts)
          .where(
            and(
              eq(glAccounts.tenantId, w.scope.tenantId),
              eq(glAccounts.organizationId, w.scope.organizationId),
              inArray(glAccounts.code, ['R-opening_balance_equity', 'R-revenue_services']),
            ),
          ),
      READ_ONLY,
    );
    const equity = accounts.find((account) => account.code === 'R-opening_balance_equity');
    const revenue = accounts.find((account) => account.code === 'R-revenue_services');
    if (!equity || !revenue) throw new Error('opening journal accounts were not seeded');
    let requested: unknown;
    let requestedKey: string | undefined;
    const journalId = randomUUID();
    const journals = {
      create: async (body: unknown, key: string) => {
        requested = body;
        requestedKey = key;
        return { id: journalId, kind: 'opening', status: 'draft' } as never;
      },
    } as unknown as GlManualJournalsService;
    const body = {
      memo: 'Opening balances',
      lines: [
        {
          glAccountId: equity.id,
          side: 'debit' as const,
          currency: 'NPR' as const,
          amount: '50000.00',
          fxRate: '1',
        },
        {
          glAccountId: revenue.id,
          side: 'credit' as const,
          currency: 'NPR' as const,
          amount: '50000.00',
          fxRate: '1',
        },
      ],
    };
    const created = await service(journals).createJournal(body, 'f33-opening-key');

    expect(created.id).toBe(journalId);
    expect(requested).toEqual({ ...body, kind: 'opening', accountingDate: '2026-07-16' });
    expect(requestedKey).toBe('f33-opening-key');
  });

  it('I11 refuses inventory and control accounts and requires a start date for the journal', async () => {
    const w = await prepareWorld();
    const accounts = await withTx(
      h.db,
      w.scope,
      w.user,
      async (tx) =>
        tx
          .select({ id: glAccounts.id, code: glAccounts.code })
          .from(glAccounts)
          .where(
            and(
              eq(glAccounts.tenantId, w.scope.tenantId),
              eq(glAccounts.organizationId, w.scope.organizationId),
              inArray(glAccounts.code, ['R-ar_control', 'R-revenue_services']),
            ),
          ),
      READ_ONLY,
    );
    const control = accounts.find((account) => account.code === 'R-ar_control');
    const inventory = accounts.find((account) => account.code === 'R-revenue_services');
    if (!control || !inventory) throw new Error('opening journal test accounts were not seeded');
    await withTx(h.db, w.scope, w.user, async (tx) => {
      await tx.insert(glAccountLinks).values({
        ...w.scope,
        ownerType: 'catalog_category',
        ownerId: randomUUID(),
        purpose: 'inventory',
        glAccountId: inventory.id,
      });
    });
    const opening = service();
    const body = (glAccountId: string) => ({
      memo: 'Opening balances',
      lines: [
        {
          glAccountId,
          side: 'debit' as const,
          currency: 'NPR' as const,
          amount: '100.00',
          fxRate: '1',
        },
        {
          glAccountId,
          side: 'credit' as const,
          currency: 'NPR' as const,
          amount: '100.00',
          fxRate: '1',
        },
      ],
    });

    await expect(opening.createJournal(body(inventory.id), 'inventory-key')).rejects.toMatchObject({
      code: 'opening_inventory_account',
      message: 'Line 1: stock accounts get their opening balance from the stock count',
    });
    await expect(opening.createJournal(body(control.id), 'control-key')).rejects.toMatchObject({
      code: 'manual_journal_control_account',
    });
    await setStart(w, null);
    await expect(
      opening.createJournal(body(inventory.id), 'missing-start-key'),
    ).rejects.toMatchObject({
      response: { code: 'books_start_date_missing' },
    });
  });

  it('I13 returns the start, opening journal, totals, differences, and last import', async () => {
    const w = await prepareWorld();
    const codes = await partyCodes(w);
    const importService = service();
    const preview = await importService.preview(
      'opening.csv',
      csv([`receivable,${codes.get(w.customerId)},INV-1,2026-06-01,,NPR,1000.00,`]),
    );
    await importService.commit(preview.id);
    const journalId = randomUUID();
    await withTx(h.db, w.scope, w.user, async (tx) => {
      await tx.insert(manualJournals).values({
        ...w.scope,
        id: journalId,
        kind: 'opening',
        accountingDate: '2026-07-16',
        memo: 'Opening balances',
        preparedBy: w.user.id,
      });
    });
    const createdAt = '2026-08-01T06:30:00.000Z';
    const journals = {
      detail: async () =>
        ({
          id: journalId,
          number: null,
          seq: null,
          fiscalYear: null,
          kind: 'opening',
          accountingDate: '2026-07-16',
          memo: 'Opening balances',
          status: 'draft',
          reversesManualJournalId: null,
          autoReverseOn: null,
          approvalRequestId: null,
          preparedBy: w.user.id,
          totalNpr: '1000.00',
          submittedAt: null,
          postedAt: null,
          version: 1,
          createdAt,
          updatedAt: createdAt,
          preparedByName: 'Finance User',
          journalId: null,
          reversedByManualJournalId: null,
          lines: [],
          attachmentDocumentIds: [],
          totalDebitNpr: '1000.00',
          totalCreditNpr: '1000.00',
        }) as never,
    } as unknown as GlManualJournalsService;

    const status = await service(journals).status();

    expect(OpeningStatusDtoSchema.parse(status)).toMatchObject({
      booksStartDate: '2026-07-17',
      openingJournal: { id: journalId, kind: 'opening', status: 'draft' },
      receivablesNpr: '1000.00',
      payablesNpr: '0.00',
      customerAdvancesNpr: '0.00',
      vendorAdvancesNpr: '0.00',
      controlDifferenceArNpr: '0.00',
      controlDifferenceApNpr: '0.00',
      lastImport: { id: preview.id, status: 'committed' },
    });
  });

  it('I4 opens imported receivables and payables once and clears their start differences', async () => {
    const w = await prepareWorld();
    const codes = await partyCodes(w);
    const opening = service();
    const preview = await opening.preview(
      'opening.csv',
      csv([
        `receivable,${codes.get(w.customerId)},INV-1,2026-06-01,,NPR,1000.00,`,
        `payable,${codes.get(w.vendorId)},BILL-1,2026-06-02,,USD,10.00,133.500000`,
      ]),
    );

    const first = await opening.commit(preview.id);
    const replay = await opening.commit(preview.id);
    expect(first).toEqual(replay);
    expect(first.status).toBe('committed');
    const saved = await withTx(
      h.db,
      w.scope,
      w.user,
      async (tx) => ({
        items: await tx
          .select({
            side: openItems.side,
            direction: openItems.direction,
            sourceType: openItems.sourceType,
            amountNpr: openItems.amountNpr,
            fxSource: openItems.fxSource,
          })
          .from(openItems)
          .where(
            and(
              eq(openItems.tenantId, w.scope.tenantId),
              eq(openItems.organizationId, w.scope.organizationId),
            ),
          ),
        events: await tx
          .select({ id: postingEvents.id, accountingDate: postingEvents.accountingDate })
          .from(postingEvents)
          .where(
            and(
              eq(postingEvents.tenantId, w.scope.tenantId),
              eq(postingEvents.organizationId, w.scope.organizationId),
              eq(postingEvents.event, 'finance.opening_item.recorded'),
            ),
          ),
      }),
      READ_ONLY,
    );
    expect(saved.items).toHaveLength(2);
    expect(saved.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          side: 'receivable',
          direction: 'debit',
          sourceType: 'opening_receivable',
          amountNpr: '1000.00',
        }),
        expect.objectContaining({
          side: 'payable',
          direction: 'credit',
          sourceType: 'opening_payable',
          amountNpr: '1335.00',
          fxSource: 'opening_import',
        }),
      ]),
    );
    expect(saved.events).toHaveLength(2);
    expect(saved.events.every((event) => event.accountingDate === '2026-07-16')).toBe(true);
    const status = await opening.status();
    expect(status).toMatchObject({
      receivablesNpr: '1000.00',
      payablesNpr: '1335.00',
      controlDifferenceArNpr: '0.00',
      controlDifferenceApNpr: '0.00',
      lastImport: { id: preview.id, status: 'committed' },
    });
    await h.postAll(w);
    const tieOuts = await h.tieOuts(w, '2099-12-31');
    expect(tieOuts.find((row) => row.key === 'T3')?.difference).toBe('0.00');
    expect(tieOuts.find((row) => row.key === 'T5')?.difference).toBe('0.00');
  });

  it('I8 carries only the open amount of pre-start invoices and bills once', async () => {
    const w = await prepareUnstartedWorld();
    const invoice = await h.issueInvoice(w, {
      issueDate: '2026-06-10',
      lines: [{ supplyKind: 'service', taxable: '5000.00', vat: '0.00' }],
    });
    const earlyReceipt = await h.verifyPayment(w, { receivedOn: '2026-07-01', amount: '2000.00' });
    const lateReceipt = await h.verifyPayment(w, { receivedOn: '2026-07-20', amount: '1000.00' });
    await h.allocate(w, invoice.openItemId, earlyReceipt.openItemId, '2000.00');
    await withTx(h.db, w.scope, w.user, async (tx) => {
      await tx.insert(openItemAllocations).values({
        ...w.scope,
        id: randomUUID(),
        debitItemId: invoice.openItemId,
        creditItemId: lateReceipt.openItemId,
        amount: '1000.00',
        createdBy: w.user.id,
        createdAt: new Date('2026-07-20T10:00:00+05:45'),
      });
    });
    const bill = await h.approveBill(w, {
      invoiceDate: '2026-07-01',
      lines: [{ net: '3000.00', vat: '0.00' }],
    });
    await setStart(w, '2026-07-17');
    const opening = service();
    const first = await opening.preview('opening.csv', csv([]));
    await opening.commit(first.id);
    const carried = await withTx(
      h.db,
      w.scope,
      w.user,
      async (tx) =>
        tx
          .select({ sourceId: postingEvents.sourceId, payload: postingEvents.payload })
          .from(postingEvents)
          .where(
            and(
              eq(postingEvents.tenantId, w.scope.tenantId),
              eq(postingEvents.organizationId, w.scope.organizationId),
              eq(postingEvents.event, 'finance.opening_item.recorded'),
              inArray(postingEvents.sourceId, [invoice.openItemId, bill.openItemId]),
            ),
          ),
      READ_ONLY,
    );

    expect(carried).toHaveLength(2);
    expect(carried).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          sourceId: invoice.openItemId,
          payload: expect.objectContaining({
            components: [expect.objectContaining({ amount: '3000.00', amountNpr: '3000.00' })],
          }),
        }),
        expect.objectContaining({
          sourceId: bill.openItemId,
          payload: expect.objectContaining({
            components: [expect.objectContaining({ amount: '3000.00', amountNpr: '3000.00' })],
          }),
        }),
      ]),
    );
    expect(await opening.status()).toMatchObject({
      receivablesNpr: '3000.00',
      payablesNpr: '3000.00',
      controlDifferenceArNpr: '0.00',
      controlDifferenceApNpr: '0.00',
    });
    const second = await opening.preview('opening-again.csv', csv([]));
    await opening.commit(second.id);
    await expect(
      withTx(
        h.db,
        w.scope,
        w.user,
        async (tx) =>
          tx
            .select({ id: postingEvents.id })
            .from(postingEvents)
            .where(
              and(
                eq(postingEvents.tenantId, w.scope.tenantId),
                eq(postingEvents.organizationId, w.scope.organizationId),
                eq(postingEvents.event, 'finance.opening_item.recorded'),
              ),
            ),
        READ_ONLY,
      ),
    ).resolves.toHaveLength(2);
  });

  it('I15 carries customer and vendor advances to T4 and T5', async () => {
    const w = await prepareUnstartedWorld();
    const customerAdvance = await h.verifyPayment(w, {
      receivedOn: '2026-07-05',
      amount: '2000.00',
    });
    const vendorAdvance = await withTx(h.db, w.scope, w.user, async (tx) => {
      const { item } = await h.ledger.openItem(tx, w.scope, w.user, {
        side: 'payable',
        direction: 'debit',
        partyId: w.vendorId,
        sourceType: 'vendor_payment',
        sourceId: randomUUID(),
        currency: 'NPR',
        amount: '500.00',
        amountNpr: '500.00',
        fxRate: '1',
        documentDate: '2026-07-06',
        accountingDate: '2026-07-06',
      });
      return item.id;
    });
    await setStart(w, '2026-07-17');
    const opening = service();
    const preview = await opening.preview('opening.csv', csv([]));
    await opening.commit(preview.id);
    const status = await opening.status();
    expect(status).toMatchObject({
      customerAdvancesNpr: '2000.00',
      vendorAdvancesNpr: '500.00',
      controlDifferenceArNpr: '0.00',
      controlDifferenceApNpr: '0.00',
    });
    await h.postAll(w);
    const events = await withTx(
      h.db,
      w.scope,
      w.user,
      async (tx) =>
        tx
          .select({ sourceId: postingEvents.sourceId, payload: postingEvents.payload })
          .from(postingEvents)
          .where(
            and(
              eq(postingEvents.tenantId, w.scope.tenantId),
              eq(postingEvents.organizationId, w.scope.organizationId),
              eq(postingEvents.event, 'finance.opening_item.recorded'),
              inArray(postingEvents.sourceId, [customerAdvance.openItemId, vendorAdvance]),
            ),
          ),
      READ_ONLY,
    );
    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          sourceId: customerAdvance.openItemId,
          payload: expect.objectContaining({
            components: [
              expect.objectContaining({ key: 'opening_customer_advance', amount: '2000.00' }),
            ],
          }),
        }),
        expect.objectContaining({
          sourceId: vendorAdvance,
          payload: expect.objectContaining({
            components: [
              expect.objectContaining({ key: 'opening_vendor_advance', amount: '500.00' }),
            ],
          }),
        }),
      ]),
    );
    const tieOuts = await h.tieOuts(w, '2099-12-31');
    expect(tieOuts.find((row) => row.key === 'T4')?.difference).toBe('0.00');
    expect(tieOuts.find((row) => row.key === 'T5')?.difference).toBe('0.00');
  });

  it('I6 commits expiry before returning the expired-preview error', async () => {
    const w = await prepareWorld();
    const codes = await partyCodes(w);
    const opening = service();
    const preview = await opening.preview(
      'opening.csv',
      csv([`receivable,${codes.get(w.customerId)},INV-1,2026-06-01,,NPR,1000.00,`]),
    );
    now = new Date(now.getTime() + 8 * 24 * 60 * 60 * 1000);

    await expect(opening.commit(preview.id)).rejects.toMatchObject({
      code: 'opening_import_expired',
    });
    await expect(opening.getImport(preview.id)).resolves.toMatchObject({
      status: 'expired',
      rows: [],
    });
  });

  it('I14 refuses a commit before the books start date', async () => {
    const w = await prepareWorld();
    const codes = await partyCodes(w);
    const opening = service();
    const preview = await opening.preview(
      'opening.csv',
      csv([`receivable,${codes.get(w.customerId)},INV-1,2026-06-01,,NPR,1000.00,`]),
    );
    now = new Date('2026-07-10T12:00:00+05:45');
    await expect(opening.commit(preview.id)).rejects.toMatchObject({
      code: 'opening_import_has_errors',
      message:
        'The books start on 2026-07-17. Commit the import on or after that day, so every payment made before it is counted',
    });
    await expect(
      withTx(
        h.db,
        w.scope,
        w.user,
        async (tx) =>
          tx
            .select({ id: openItems.id })
            .from(openItems)
            .where(
              and(
                eq(openItems.tenantId, w.scope.tenantId),
                eq(openItems.organizationId, w.scope.organizationId),
              ),
            ),
        READ_ONLY,
      ),
    ).resolves.toHaveLength(0);
  });
});
