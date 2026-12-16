import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import type { Permission } from '@bos/contracts';
import {
  bankEntries,
  cashAccounts,
  createCompanyBankAccount,
  glAccountLinks,
  glAccountRoles,
  glAccounts,
  journalLines,
  paymentRequests,
  payoutLines,
  payouts,
  postingExceptions,
  vendorBankAccounts,
  scoped,
} from '@bos/db';
import { Dec } from '@bos/money-rules';
import { and, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../platform/audit/audit.service';
import type { AuthzService } from '../../platform/authz/authz.service';
import type { Principal } from '../../platform/authz/principal';
import type { Actor } from '../../platform/db/tx';
import { READ_ONLY, systemActor, withTx } from '../../platform/db/tx';
import type { NotifyService } from '../../platform/notify/notify.service';
import type { MoneyService } from '../../platform/settings/money.service';
import { NumberingService } from '../../platform/settings/numbering.service';
import { PaymentsService } from '../payments/payments.service';
import { BankEntriesService } from './bank-entries.service';
import { BankTieOut } from './bank-tie-out';
import { BankBookService } from './bank-book.service';
import { CashAccountsService } from './cash-accounts.service';
import { ReceiptDepositsService } from './receipt-deposits.service';
import type { BankCaller, BankCallerInfo } from './bank.caller';
import { createLoaderHarness, type LoaderHarness, type World } from '../gl/loaders/test/harness';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 180_000 });

let h: LoaderHarness;
let world: World;
let current: BankCallerInfo;
let caller: BankCaller;
let entries: BankEntriesService;
let deposits: ReceiptDepositsService;
let payments: PaymentsService;
let bankBook: BankBookService;
let cashService: CashAccountsService;
let primaryGlId: string;
let secondaryBankId: string;
let secondaryGlId: string;
let cashId: string;
let cashGlId: string;

const permissions: Permission[] = [
  'bank.read',
  'bank.entry.record',
  'bank.entry.confirm',
  'payment.read',
  'payment.verify',
  'payables.payout.record',
  'payables.payout.confirm',
  'settings.finance.write',
];
const grants = new Map(permissions.map((permission) => [permission, 'all' as const]));
const notify = { notifyRole: vi.fn(() => Promise.resolve()) } as unknown as NotifyService;
const money = {
  toNprSnapshot: vi.fn((_tx, _scope, input: { amount: string }) =>
    Promise.resolve({
      rate: '1',
      rateSource: 'test',
      rateDate: '2026-12-10',
      amountNpr: input.amount,
    }),
  ),
} as unknown as MoneyService;

function setActor(userId: string): Actor {
  const actor: Actor = {
    kind: 'user',
    id: userId,
    correlationId: `f17-bank-posting:${randomUUID()}`,
  };
  const principal: Principal = {
    userId,
    zitadelUserId: `zitadel:${userId}`,
    tenantId: world.scope.tenantId,
    organizationId: world.scope.organizationId,
    orgKind: 'staff',
    partyId: null,
    idpOrgId: world.idpOrgId,
    roles: ['finance'],
    departmentId: null,
    status: 'active',
    grants,
  };
  current = { scope: world.scope, actor, principal };
  return actor;
}

function entryService(): BankEntriesService {
  return new BankEntriesService(
    h.db,
    caller,
    new AuditService(h.db),
    h.ledger,
    money,
    new NumberingService(),
    notify,
  );
}

async function addGlAccount(name: string): Promise<string> {
  return withTx(h.db, world.scope, current.actor, async (tx) => {
    const [row] = await tx
      .insert(glAccounts)
      .values({
        ...world.scope,
        code: `F17-${randomUUID().slice(0, 10)}`,
        name,
        type: 'asset',
        normalSide: 'debit',
        effectiveFrom: '2000-01-01',
      })
      .returning({ id: glAccounts.id });
    return row!.id;
  });
}

async function addCashAccount(name: string): Promise<{ id: string; glAccountId: string }> {
  const glAccountId = await addGlAccount(`${name} GL`);
  const id = await withTx(h.db, world.scope, current.actor, async (tx) => {
    const [row] = await tx
      .insert(cashAccounts)
      .values({ ...world.scope, name, currency: 'NPR' })
      .returning({ id: cashAccounts.id });
    await tx.insert(glAccountLinks).values({
      ...world.scope,
      ownerType: 'cash_account',
      ownerId: row!.id,
      purpose: 'cash',
      glAccountId,
    });
    return row!.id;
  });
  return { id, glAccountId };
}

async function addBankAccount(name: string): Promise<{ id: string; glAccountId: string }> {
  const account = await createCompanyBankAccount(h.appPool, {
    ...world.scope,
    name,
    last4: randomUUID().replaceAll('-', '').slice(0, 4).toUpperCase(),
  });
  const glAccountId = await addGlAccount(`${name} GL`);
  await withTx(h.db, world.scope, current.actor, (tx) =>
    tx.insert(glAccountLinks).values({
      ...world.scope,
      ownerType: 'company_bank_account',
      ownerId: account.id,
      purpose: 'bank',
      glAccountId,
    }),
  );
  return { id: account.id, glAccountId };
}

async function linkFor(ownerType: string, ownerId: string): Promise<string> {
  return withTx(
    h.db,
    world.scope,
    systemActor('f17-bank-posting-test'),
    async (tx) => {
      const [row] = await tx
        .select({ glAccountId: glAccountLinks.glAccountId })
        .from(glAccountLinks)
        .where(
          scoped(world.scope).where(
            glAccountLinks,
            and(eq(glAccountLinks.ownerType, ownerType), eq(glAccountLinks.ownerId, ownerId)),
          ),
        );
      return row!.glAccountId;
    },
    READ_ONLY,
  );
}

async function balance(glAccountId: string): Promise<string> {
  return withTx(
    h.db,
    world.scope,
    systemActor('f17-bank-posting-test'),
    async (tx) => {
      const rows = await tx
        .select({ debitNpr: journalLines.debitNpr, creditNpr: journalLines.creditNpr })
        .from(journalLines)
        .where(
          scoped(world.scope).where(
            journalLines,
            and(eq(journalLines.glAccountId, glAccountId), eq(journalLines.generation, 1)),
          ),
        );
      return rows
        .reduce((total, row) => total.plus(row.debitNpr).minus(row.creditNpr), new Dec(0))
        .toFixed(2);
    },
    READ_ONLY,
  );
}

async function roleBalance(roleKey: string): Promise<string> {
  const glAccountId = await withTx(
    h.db,
    world.scope,
    systemActor('f17-bank-posting-test'),
    async (tx) => {
      const [row] = await tx
        .select({ glAccountId: glAccountRoles.glAccountId })
        .from(glAccountRoles)
        .where(scoped(world.scope).where(glAccountRoles, eq(glAccountRoles.roleKey, roleKey)));
      return row!.glAccountId;
    },
    READ_ONLY,
  );
  return balance(glAccountId);
}

async function postAll(): Promise<Record<string, 'posted' | 'exception' | 'skipped'>> {
  return h.postAll(world);
}

function transfer(over: Partial<Parameters<BankEntriesService['record']>[0]> = {}) {
  return {
    kind: 'transfer' as const,
    fromBankAccountId: world.bankAccountId,
    toBankAccountId: secondaryBankId,
    amount: '1000.00',
    currency: 'NPR' as const,
    entryDate: '2026-12-10',
    ...over,
  };
}

async function confirmedEntry(body: Parameters<BankEntriesService['record']>[0]): Promise<string> {
  const recorded = await entries.record(body, randomUUID());
  setActor(world.verifierUserId);
  await entries.confirm(recorded.id, { expectedVersion: recorded.version }, randomUUID());
  setActor(world.user.id);
  return recorded.id;
}

async function makeCashPayout(): Promise<{ payoutId: string; eventId: string }> {
  const amount = '125.00';
  const payoutId = randomUUID();
  const tag = randomUUID().slice(0, 8);
  const [vendorBank] = await withTx(h.db, world.scope, current.actor, (tx) =>
    tx
      .insert(vendorBankAccounts)
      .values({
        tenantId: world.scope.tenantId,
        vendorId: world.vendorId,
        bankName: 'F17 Fixture Bank',
        accountName: 'F17 Vendor Account',
        accountNumberEnc: Buffer.from([0]),
        accountFingerprint: `f17-${randomUUID()}`,
        last4: '4321',
        proposedBy: world.user.id,
        proposedVia: 'staff',
      })
      .returning({ id: vendorBankAccounts.id }),
  );
  const event = await withTx(h.db, world.scope, world.user, async (tx) => {
    const [request] = await tx
      .insert(paymentRequests)
      .values({
        ...world.scope,
        vendorId: world.vendorId,
        paymentType: 'settlement',
        currency: 'NPR',
        totalAmount: amount,
        fromBankAccountId: world.bankAccountId,
        vendorBankAccountId: vendorBank!.id,
        bankLast4: '4321',
        status: 'approved',
        requestedBy: world.user.id,
      })
      .returning({ id: paymentRequests.id });
    await tx.insert(payouts).values({
      ...world.scope,
      id: payoutId,
      payeeKind: 'vendor',
      vendorId: world.vendorId,
      paymentRequestId: request!.id,
      method: 'cash',
      fromBankAccountId: null,
      fromCashAccountId: cashId,
      currency: 'NPR',
      amount,
      paidOn: '2026-12-10',
      recordedBy: world.user.id,
    });
    const { item } = await h.ledger.openItem(tx, world.scope, world.user, {
      side: 'payable',
      direction: 'debit',
      partyId: world.vendorId,
      sourceType: 'vendor_payment',
      sourceId: payoutId,
      currency: 'NPR',
      amount,
      amountNpr: amount,
      fxRate: '1',
      documentDate: '2026-12-10',
      accountingDate: '2026-12-10',
    });
    await tx.insert(payoutLines).values({
      ...world.scope,
      payoutId,
      lineNo: 1,
      sourceKind: 'open_item',
      openItemId: item.id,
      amount,
    });
    await tx
      .update(payouts)
      .set({
        status: 'confirmed',
        number: `PV-F17-${tag}`,
        seq: 1,
        fiscalYear: `F17-${tag}`,
        confirmedBy: world.verifierUserId,
        confirmedAt: new Date(),
        fxRate: '1.000000',
        amountNpr: amount,
        updatedAt: new Date(),
      })
      .where(eq(payouts.id, payoutId));
    return h.ledger.recordEvent(tx, world.scope, world.user, {
      sourceType: 'vendor_payment',
      sourceId: payoutId,
      event: 'vendor_payment_made',
      accountingDate: '2026-12-10',
    });
  });
  return { payoutId, eventId: event.event.id };
}

beforeAll(async () => {
  h = await createLoaderHarness(drizzle);
  world = await h.newWorld();
  setActor(world.user.id);
  await h.seedBooks(world);
  h.tieOutRegistry.register(new BankTieOut().check());
  primaryGlId = await linkFor('company_bank_account', world.bankAccountId);
  const secondary = await addBankAccount('F17 second bank');
  secondaryBankId = secondary.id;
  secondaryGlId = secondary.glAccountId;
  const cash = await addCashAccount('F17 petty cash');
  cashId = cash.id;
  cashGlId = cash.glAccountId;
  caller = { current: () => current };
  setActor(world.user.id);
  entries = entryService();
  deposits = new ReceiptDepositsService(h.db, caller, new AuditService(h.db), h.ledger);
  payments = new PaymentsService(
    h.db,
    { assert: () => undefined } as unknown as AuthzService,
    money,
    new NumberingService(),
    new AuditService(h.db),
    h.ledger,
    notify,
  );
  bankBook = new BankBookService(h.db, caller, new AuditService(h.db));
  cashService = new CashAccountsService(h.db, caller, new AuditService(h.db), bankBook);
});

afterAll(async () => {
  await h?.stop();
});

describe('bank postings and T9', () => {
  it('G1 posts a confirmed transfer as one balanced journal', async () => {
    await confirmedEntry(transfer());
    await postAll();
    expect(await balance(secondaryGlId)).toBe('1000.00');
    expect(await balance(primaryGlId)).toBe('-1000.00');
  });

  it('G2 posts a bank charge to the bank charges role', async () => {
    await confirmedEntry({
      kind: 'bank_charge',
      fromBankAccountId: world.bankAccountId,
      amount: '50.00',
      currency: 'NPR',
      entryDate: '2026-12-10',
    });
    await postAll();
    expect(await roleBalance('bank_charges')).toBe('50.00');
    expect(await balance(primaryGlId)).toBe('-1050.00');
  });

  it('G3 empties bank_unassigned when every receipt is assigned', async () => {
    const first = await h.verifyPayment(world, { receivedOn: '2026-12-10', amount: '200.00' });
    const second = await h.verifyPayment(world, { receivedOn: '2026-12-10', amount: '100.00' });
    setActor(world.verifierUserId);
    await deposits.assign(
      first.paymentId,
      { expectedVersion: 1, depositBankAccountId: world.bankAccountId },
      randomUUID(),
    );
    await deposits.assign(
      second.paymentId,
      { expectedVersion: 1, depositCashAccountId: cashId },
      randomUUID(),
    );
    setActor(world.user.id);
    await postAll();
    expect(await roleBalance('bank_unassigned')).toBe('0.00');
    expect(await balance(primaryGlId)).toBe('-850.00');
    expect(await balance(cashGlId)).toBe('100.00');
  });

  it('G4 keeps bank_unassigned and the bank at zero after an assigned receipt is reversed', async () => {
    const payment = await h.verifyPayment(world, { receivedOn: '2026-12-10', amount: '90.00' });
    const actor = setActor(world.verifierUserId);
    const assigned = await deposits.assign(
      payment.paymentId,
      { expectedVersion: 1, depositBankAccountId: world.bankAccountId },
      randomUUID(),
    );
    await payments.reverseVerified(
      world.scope,
      actor,
      payment.paymentId,
      { expectedVersion: assigned.version, reason: 'Reversed during bank posting test' },
      randomUUID(),
    );
    setActor(world.user.id);
    await postAll();
    expect(await balance(primaryGlId)).toBe('-850.00');
    expect(await roleBalance('bank_unassigned')).toBe('0.00');
  });

  it('G5 posts a cash payout to the cash account without a posting exception', async () => {
    const { eventId } = await makeCashPayout();
    const result = await postAll();
    expect(result[eventId]).toBe('posted');
    expect(await balance(cashGlId)).toBe('-25.00');
    const exceptions = await withTx(
      h.db,
      world.scope,
      systemActor('f17-bank-posting-test'),
      (tx) =>
        tx.select().from(postingExceptions).where(scoped(world.scope).where(postingExceptions)),
      READ_ONLY,
    );
    expect(exceptions.filter((row) => row.postingEventId === eventId)).toEqual([]);
  });

  it('G6 holds T9 after receipts, payouts and every bank entry kind', async () => {
    await confirmedEntry({
      kind: 'interest',
      toBankAccountId: secondaryBankId,
      amount: '5.00',
      currency: 'NPR',
      entryDate: '2026-12-10',
    });
    const beforePosting = (await h.tieOuts(world, '2026-12-14')).find((row) => row.key === 'T9');
    expect(beforePosting?.difference).not.toBe('0.00');
    await postAll();

    await confirmedEntry({
      kind: 'interest',
      toBankAccountId: secondaryBankId,
      amount: '10.00',
      currency: 'NPR',
      entryDate: '2026-12-10',
    });
    await confirmedEntry({
      kind: 'cash_deposit',
      fromCashAccountId: cashId,
      toBankAccountId: secondaryBankId,
      amount: '30.00',
      currency: 'NPR',
      entryDate: '2026-12-10',
    });
    const reversedId = await confirmedEntry({
      kind: 'cash_withdrawal',
      fromBankAccountId: secondaryBankId,
      toCashAccountId: cashId,
      amount: '75.00',
      currency: 'NPR',
      entryDate: '2026-12-10',
    });
    const confirmed = await withTx(
      h.db,
      world.scope,
      systemActor('f17-bank-posting-test'),
      async (tx) => {
        const [row] = await tx
          .select({ version: bankEntries.version })
          .from(bankEntries)
          .where(scoped(world.scope).where(bankEntries, eq(bankEntries.id, reversedId)));
        return row!.version;
      },
      READ_ONLY,
    );
    await entries.reverse(
      reversedId,
      { expectedVersion: confirmed, reason: 'Reverse test withdrawal' },
      randomUUID(),
    );
    await postAll();
    const tieOut = (await h.tieOuts(world, '2026-12-14')).find((row) => row.key === 'T9');
    expect(tieOut?.difference).toBe('0.00');
    expect(await balance(secondaryGlId)).toBe('1045.00');
    expect(await balance(cashGlId)).toBe('-55.00');
  });

  it('G7 refuses retiring a cash account that holds money', async () => {
    const account = (await cashService.list()).find((row) => row.id === cashId)!;
    await expect(
      cashService.retire(cashId, { expectedVersion: account.version }, randomUUID()),
    ).rejects.toMatchObject({ status: 409, response: { code: 'cash_account_has_balance' } });
  });
});

describe('tax payouts', () => {
  it('G4 a confirmed tax payout counts once in T9', async () => {
    const amount = '100.00';
    const payoutId = randomUUID();
    const tag = randomUUID().slice(0, 8);
    const event = await withTx(h.db, world.scope, world.user, async (tx) => {
      await tx.insert(payouts).values({
        ...world.scope,
        id: payoutId,
        payeeKind: 'tax_authority',
        method: 'bank_transfer',
        fromBankAccountId: world.bankAccountId,
        currency: 'NPR',
        amount,
        paidOn: '2026-12-10',
        recordedBy: world.user.id,
        status: 'recorded',
      });
      await tx.insert(payoutLines).values({
        ...world.scope,
        payoutId,
        lineNo: 1,
        sourceKind: 'advance',
        amount,
      });
      await tx
        .update(payouts)
        .set({
          status: 'confirmed',
          number: `PV-F21-${tag}`,
          seq: 1,
          fiscalYear: `F21-${tag}`,
          confirmedBy: world.verifierUserId,
          confirmedAt: new Date(),
          fxRate: '1.000000',
          amountNpr: amount,
        })
        .where(eq(payouts.id, payoutId));
      return h.ledger.recordPosting(tx, world.scope, world.user, {
        eventType: 'finance.tax_payment.confirmed',
        sourceType: 'tax_payout',
        sourceId: payoutId,
        accountingDate: '2026-12-10',
        documentDate: '2026-12-10',
        currency: 'NPR',
        fxRate: '1',
        fxSource: null,
        fxDate: null,
        components: [
          {
            key: 'vat',
            amount,
            amountNpr: amount,
            link: { ownerType: 'company_bank_account', ownerId: world.bankAccountId },
          },
        ],
      });
    });
    expect(event.created).toBe(true);
    await postAll();
    const tieOut = (await h.tieOuts(world, '2026-12-14')).find((row) => row.key === 'T9');
    expect(tieOut?.difference).toBe('0.00');
  });
});
