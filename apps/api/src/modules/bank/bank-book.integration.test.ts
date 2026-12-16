import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import {
  bankMatchGroups,
  bankMatchItems,
  bankReconciliations,
  cashAccounts,
  companyBankAccounts,
  createCompanyBankAccount,
  glAccountLinks,
  glAccounts,
  glBooks,
  journalLines,
  journals,
  postingEvents,
} from '@bos/db';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../platform/audit/audit.service';
import { withTx } from '../../platform/db/tx';
import { BankBookService } from './bank-book.service';
import { as, bankWorld, closeBankWorld, type BankWorld } from './test/harness';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let world: BankWorld;
let book: BankBookService;

beforeAll(async () => {
  world = await bankWorld();
  book = new BankBookService(world.db, world.caller, new AuditService(world.db));
  await withTx(world.db, world.scope, world.caller.current().actor, async (tx) => {
    await tx.insert(glBooks).values({ ...world.scope, currentGeneration: 1, state: 'trial' });
  });
});

beforeEach(() => as(world, 'finance'));

afterAll(async () => {
  if (world) await closeBankWorld(world);
});

async function addGlAccount(label: string): Promise<string> {
  return withTx(world.db, world.scope, world.caller.current().actor, async (tx) => {
    const [row] = await tx
      .insert(glAccounts)
      .values({
        ...world.scope,
        code: `F17-${randomUUID().slice(0, 10)}`,
        name: label,
        type: 'asset',
        normalSide: 'debit',
        effectiveFrom: '2020-01-01',
      })
      .returning({ id: glAccounts.id });
    return row!.id;
  });
}

async function createCashAccount(name: string) {
  return withTx(world.db, world.scope, world.caller.current().actor, async (tx) => {
    const [row] = await tx
      .insert(cashAccounts)
      .values({ ...world.scope, name, currency: 'NPR' })
      .returning({ id: cashAccounts.id });
    return row!.id;
  });
}

async function link(kind: 'bank' | 'cash', ownerId: string, glAccountId: string) {
  await withTx(world.db, world.scope, world.caller.current().actor, (tx) =>
    tx.insert(glAccountLinks).values({
      ...world.scope,
      ownerType: kind === 'bank' ? 'company_bank_account' : 'cash_account',
      ownerId,
      purpose: kind,
      glAccountId,
    }),
  );
}

async function post(
  lines: {
    glAccountId: string;
    side: 'debit' | 'credit';
    amount: string;
    date: string;
    memo?: string;
  }[],
): Promise<string[]> {
  const transactionKey = randomUUID();
  return withTx(world.db, world.scope, world.caller.current().actor, async (tx) => {
    const [event] = await tx
      .insert(postingEvents)
      .values({
        ...world.scope,
        sourceType: 'manual',
        sourceId: transactionKey,
        event: `bank_book_test_${transactionKey}`,
        payload: {},
      })
      .returning({ id: postingEvents.id });
    const [journal] = await tx
      .insert(journals)
      .values({
        ...world.scope,
        generation: 1,
        postingEventId: event!.id,
        accountingDate: lines[0]!.date,
        documentDate: lines[0]!.date,
        journalType: 'manual',
        sourceType: 'manual',
        sourceId: transactionKey,
        sourceNumber: `BB-${transactionKey.slice(0, 8)}`,
        memo: 'Bank book fixture',
        totalNpr: lines.find((line) => line.side === 'debit')!.amount,
      })
      .returning({ id: journals.id });
    const insertedLines = await tx
      .insert(journalLines)
      .values(
        lines.map((line, index) => ({
          ...world.scope,
          journalId: journal!.id,
          lineNo: index + 1,
          glAccountId: line.glAccountId,
          debitNpr: line.side === 'debit' ? line.amount : '0.00',
          creditNpr: line.side === 'credit' ? line.amount : '0.00',
          currency: 'NPR',
          amount: line.amount,
          fxRate: '1',
          accountingDate: line.date,
          generation: 1,
          memo: line.memo ?? null,
        })),
      )
      .returning({ id: journalLines.id });
    return insertedLines.map((line) => line.id);
  });
}

async function auditCount(entityId: string, action: string): Promise<number> {
  const result = await world.ownerPool.query<{ count: string }>(
    'SELECT count(*)::text AS count FROM audit.audit_events WHERE entity_id = $1 AND action = $2',
    [entityId, action],
  );
  return Number(result.rows[0]?.count ?? 0);
}

const query = (
  over: Partial<{
    kind: 'bank' | 'cash';
    from: string;
    to: string;
    limit: number;
    offset: number;
  }> = {},
) => ({
  kind: 'bank' as const,
  from: '2026-12-01',
  to: '2026-12-31',
  limit: 25,
  offset: 0,
  ...over,
});

describe('bank book', () => {
  it('B1 lists bank accounts before cash accounts with their book balances', async () => {
    const cashId = await createCashAccount(`F17 cash ${randomUUID().slice(0, 8)}`);
    const bankGl = await addGlAccount('F17 book bank');
    const cashGl = await addGlAccount('F17 book cash');
    const contra = await addGlAccount('F17 book contra');
    await link('bank', world.bankAccounts.primary, bankGl);
    await link('cash', cashId, cashGl);
    await post([
      { glAccountId: cashGl, side: 'debit', amount: '300.00', date: '2026-12-03' },
      { glAccountId: bankGl, side: 'credit', amount: '300.00', date: '2026-12-03' },
    ]);
    const listed = await book.accounts();
    const bank = listed.find((row) => row.id === world.bankAccounts.primary);
    const cash = listed.find((row) => row.id === cashId);
    const unlinked = listed.find((row) => row.id === world.bankAccounts.secondary);
    expect(bank).toMatchObject({
      kind: 'bank',
      bookBalance: '-300.00',
      lastReconciledOn: null,
      linked: true,
    });
    expect(cash).toMatchObject({
      kind: 'cash',
      bookBalance: '300.00',
      lastReconciledOn: null,
      linked: true,
    });
    expect(unlinked).toMatchObject({ linked: false, bookBalance: '0.00' });
    expect(listed.findIndex((row) => row.kind === 'bank')).toBeLessThan(
      listed.findIndex((row) => row.id === cashId),
    );
    expect(contra).toBeTruthy();
  });

  it('B2 shows an opening balance, one range line and its closing balance', async () => {
    const account = await createCompanyBankAccount(world.appPool, {
      ...world.scope,
      name: `F17 range bank ${randomUUID().slice(0, 6)}`,
      last4: randomUUID().replaceAll('-', '').slice(0, 4).toUpperCase(),
    });
    const glId = await addGlAccount('F17 range bank ledger');
    const contra = await addGlAccount('F17 range contra');
    await link('bank', account.id, glId);
    await post([
      { glAccountId: glId, side: 'debit', amount: '500.00', date: '2026-12-01' },
      { glAccountId: contra, side: 'credit', amount: '500.00', date: '2026-12-01' },
    ]);
    await post([
      {
        glAccountId: glId,
        side: 'credit',
        amount: '100.00',
        date: '2026-12-03',
        memo: 'Bank charge',
      },
      { glAccountId: contra, side: 'debit', amount: '100.00', date: '2026-12-03' },
    ]);
    const result = await book.book(account.id, query({ from: '2026-12-02', to: '2026-12-03' }));
    expect(result).toMatchObject({ total: 1, book: { opening: '500.00', closing: '400.00' } });
    expect(result.book.lines[0]).toMatchObject({
      date: '2026-12-03',
      moneyOut: '100.00',
      balance: '400.00',
      memo: 'Bank charge',
    });
  });

  it('B3 pages the lines while preserving total count', async () => {
    const account = await createCompanyBankAccount(world.appPool, {
      ...world.scope,
      name: `F17 page bank ${randomUUID().slice(0, 6)}`,
      last4: randomUUID().replaceAll('-', '').slice(0, 4).toUpperCase(),
    });
    const glId = await addGlAccount('F17 page bank ledger');
    const contra = await addGlAccount('F17 page contra');
    await link('bank', account.id, glId);
    for (const date of ['2026-12-01', '2026-12-02', '2026-12-03']) {
      await post([
        { glAccountId: glId, side: 'debit', amount: '10.00', date },
        { glAccountId: contra, side: 'credit', amount: '10.00', date },
      ]);
    }
    const result = await book.book(
      account.id,
      query({ from: '2026-12-01', to: '2026-12-03', limit: 2, offset: 2 }),
    );
    expect(result.total).toBe(3);
    expect(result.book.lines).toHaveLength(1);
    expect(result.book.lines[0]?.date).toBe('2026-12-03');
  });

  it('B4 hides payroll accounts and books from callers without payroll permission', async () => {
    as(world, 'founder');
    await book.markPayroll(world.bankAccounts.secondary, { isPayrollAccount: true }, randomUUID());
    as(world, 'finance');
    expect((await book.accounts()).some((row) => row.id === world.bankAccounts.secondary)).toBe(
      false,
    );
    await expect(book.book(world.bankAccounts.secondary, query())).rejects.toMatchObject({
      status: 404,
    });
    as(world, 'founder');
    expect((await book.accounts()).some((row) => row.id === world.bankAccounts.secondary)).toBe(
      true,
    );
    expect(
      (await book.book(world.bankAccounts.secondary, query())).book.account.isPayrollAccount,
    ).toBe(true);
    await withTx(world.db, world.scope, world.caller.current().actor, async (tx) => {
      await tx
        .update(companyBankAccounts)
        .set({ isPayrollAccount: false, payrollMarkedBy: null, payrollMarkedAt: null })
        .where(eq(companyBankAccounts.id, world.bankAccounts.secondary));
    });
  });

  it('B5 lets only a payroll permission holder change the mark and audits changes once', async () => {
    as(world, 'finance');
    await expect(
      Promise.resolve().then(() =>
        book.markPayroll(world.bankAccounts.primary, { isPayrollAccount: true }, randomUUID()),
      ),
    ).rejects.toMatchObject({ status: 403 });
    as(world, 'founder');
    const marked = await book.markPayroll(
      world.bankAccounts.primary,
      { isPayrollAccount: true },
      randomUUID(),
    );
    expect(marked.isPayrollAccount).toBe(true);
    expect(
      await auditCount(world.bankAccounts.primary, 'company_bank_account.payroll_marked'),
    ).toBe(1);
    await book.markPayroll(world.bankAccounts.primary, { isPayrollAccount: true }, randomUUID());
    expect(
      await auditCount(world.bankAccounts.primary, 'company_bank_account.payroll_marked'),
    ).toBe(1);
    await book.markPayroll(world.bankAccounts.primary, { isPayrollAccount: false }, randomUUID());
    expect(
      await auditCount(world.bankAccounts.primary, 'company_bank_account.payroll_unmarked'),
    ).toBe(1);
  });

  it('B6 refuses a start date after the end date', async () => {
    await expect(
      book.book(world.bankAccounts.primary, query({ from: '2026-12-10', to: '2026-12-01' })),
    ).rejects.toMatchObject({
      status: 400,
      response: { code: 'bad_request' },
    });
  });

  it('B7 reports approved reconciliation dates and matched book lines', async () => {
    const account = await createCompanyBankAccount(world.appPool, {
      ...world.scope,
      name: `F19 reconciled bank ${randomUUID().slice(0, 6)}`,
      last4: randomUUID().replaceAll('-', '').slice(0, 4).toUpperCase(),
    });
    const glId = await addGlAccount('F19 reconciled bank ledger');
    const contra = await addGlAccount('F19 reconciled bank contra');
    await link('bank', account.id, glId);
    const [bankLineId] = await post([
      { glAccountId: glId, side: 'debit', amount: '1000.00', date: '2026-08-31' },
      { glAccountId: contra, side: 'credit', amount: '1000.00', date: '2026-08-31' },
    ]);
    if (bankLineId === undefined) throw new Error('Expected reconciled bank line fixture');
    await withTx(world.db, world.scope, world.caller.current().actor, async (tx) => {
      const [reconciliation] = await tx
        .insert(bankReconciliations)
        .values({
          ...world.scope,
          bankAccountId: account.id,
          asOfDate: '2026-08-31',
          statementBalance: '1000.00',
          bookBalance: '1000.00',
          status: 'approved',
          preparedBy: world.users.accountant,
          approvedAt: new Date(),
          snapshot: {},
        })
        .returning({ id: bankReconciliations.id });
      if (reconciliation === undefined) throw new Error('Expected approved reconciliation fixture');
      const [group] = await tx
        .insert(bankMatchGroups)
        .values({
          ...world.scope,
          reconciliationId: reconciliation.id,
          status: 'matched',
          createdBy: world.users.finance,
        })
        .returning({ id: bankMatchGroups.id });
      if (group === undefined) throw new Error('Expected matched group fixture');
      await tx.insert(bankMatchItems).values({
        ...world.scope,
        groupId: group.id,
        journalLineId: bankLineId,
      });
    });

    const result = await book.book(account.id, query({ from: '2026-08-01', to: '2026-08-31' }));
    expect(result.book.lines).toMatchObject([{ journalLineId: bankLineId, reconciled: true }]);
    expect(result.book.account.lastReconciledOn).toBe('2026-08-31');
    const cashId = await createCashAccount(`F19 cash ${randomUUID().slice(0, 8)}`);
    expect((await book.accounts()).find((row) => row.id === cashId)?.lastReconciledOn).toBeNull();
  });
});
