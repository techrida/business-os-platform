import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import { cashAccounts, companyBankAccounts, createParty, payments } from '@bos/db';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../platform/audit/audit.service';
import { AuthzService } from '../../platform/authz/authz.service';
import { withTx } from '../../platform/db/tx';
import { NotifyService } from '../../platform/notify/notify.service';
import type { MoneyService } from '../../platform/settings/money.service';
import type { NumberingService } from '../../platform/settings/numbering.service';
import { PaymentsService } from '../payments/payments.service';
import { LedgerService } from '../ledger/ledger.service';
import { as, bankWorld, closeBankWorld, type BankWorld } from './test/harness';
import { ReceiptDepositsService } from './receipt-deposits.service';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let world: BankWorld;
let customerId: string;
let deposits: ReceiptDepositsService;
let sequence = 0;
const ledger = new LedgerService();

beforeAll(async () => {
  world = await bankWorld();
  const customer = await createParty(world.ownerPool, {
    tenantId: world.scope.tenantId,
    organizationId: world.scope.organizationId,
    kind: 'customer',
  });
  customerId = customer.partyId;
  deposits = new ReceiptDepositsService(world.db, world.caller, new AuditService(world.db), ledger);
});

beforeEach(() => as(world, 'finance'));

afterAll(async () => {
  if (world) await closeBankWorld(world);
});

async function receipt(status: 'submitted' | 'verified' | 'reversed' = 'verified') {
  sequence += 1;
  const token = randomUUID().replaceAll('-', '').slice(0, 10);
  const now = new Date();
  const verified = status !== 'submitted';
  const [row] = await withTx(world.db, world.scope, world.caller.current().actor, (tx) =>
    tx
      .insert(payments)
      .values({
        ...world.scope,
        customerPartyId: customerId,
        status,
        method: 'cash',
        currency: 'NPR',
        amount: '125.00',
        tdsWithheld: '0.00',
        receivedOn: '2026-12-03',
        fxRate: verified ? '1.000000' : null,
        fxSource: null,
        fxDate: null,
        amountNpr: verified ? '125.00' : null,
        tdsNpr: verified ? '0.00' : null,
        submittedBy: world.users.accountant,
        channel: 'staff',
        verifiedBy: verified ? world.users.finance : null,
        verifiedAt: verified ? now : null,
        number: verified ? `RCPT-F17-${token}-00001` : null,
        seq: verified ? sequence : null,
        fiscalYear: verified ? '2083/84' : null,
      })
      .returning({ id: payments.id }),
  );
  return { id: row!.id, number: `RCPT-F17-${token}-00001` };
}

async function auditCount(entityId: string, action: string): Promise<number> {
  const result = await world.ownerPool.query<{ count: string }>(
    'SELECT count(*)::text AS count FROM audit.audit_events WHERE entity_id = $1 AND action = $2',
    [entityId, action],
  );
  return Number(result.rows[0]?.count ?? 0);
}

async function eventCount(sourceId: string, event: string): Promise<number> {
  const result = await world.ownerPool.query<{ count: string }>(
    'SELECT count(*)::text AS count FROM app.posting_events WHERE source_type = $1 AND source_id = $2 AND event = $3',
    ['payment', sourceId, event],
  );
  return Number(result.rows[0]?.count ?? 0);
}

async function seedCreditItem(paymentId: string): Promise<void> {
  const actor = world.caller.current().actor;
  await withTx(world.db, world.scope, actor, (tx) =>
    ledger.openItem(tx, world.scope, actor, {
      side: 'receivable',
      direction: 'credit',
      partyId: customerId,
      sourceType: 'payment',
      sourceId: paymentId,
      currency: 'NPR',
      amount: '125.00',
      amountNpr: '125.00',
      fxRate: '1',
      documentDate: '2026-12-03',
      accountingDate: '2026-12-03',
    }),
  );
}

describe('receipt deposits', () => {
  it('U1 lists verified receipts with no deposit account', async () => {
    const verified = await receipt('verified');
    const submitted = await receipt('submitted');
    const reversed = await receipt('reversed');
    const listed = await deposits.listUnassigned({ limit: 25, offset: 0 });
    const ids = listed.items.map((item) => item.paymentId);
    expect(ids).toContain(verified.id);
    expect(ids).not.toContain(submitted.id);
    expect(ids).not.toContain(reversed.id);
    expect(listed.items.find((item) => item.paymentId === verified.id)).toMatchObject({
      number: verified.number,
      customer: { id: customerId },
      depositBankAccountId: null,
      depositCashAccountId: null,
    });
  });

  it('U2 assigns the account and moves the amount once', async () => {
    const payment = await receipt();
    const assigned = await deposits.assign(
      payment.id,
      { expectedVersion: 1, depositBankAccountId: world.bankAccounts.primary },
      randomUUID(),
    );
    expect(assigned).toMatchObject({
      paymentId: payment.id,
      depositBankAccountId: world.bankAccounts.primary,
      depositCashAccountId: null,
      version: 2,
    });
    const event = await world.ownerPool.query<{ payload: Record<string, unknown> }>(
      'SELECT payload FROM app.posting_events WHERE source_type = $1 AND source_id = $2 AND event = $3',
      ['payment', payment.id, 'finance.receipt.deposit_assigned'],
    );
    expect(event.rows[0]?.payload).toMatchObject({
      components: [
        {
          key: 'deposit',
          link: { ownerType: 'company_bank_account', ownerId: world.bankAccounts.primary },
        },
      ],
    });
    expect(await auditCount(payment.id, 'payment.deposit_assigned')).toBe(1);
    expect((await deposits.listUnassigned({ limit: 25, offset: 0 })).items).not.toContainEqual(
      expect.objectContaining({ paymentId: payment.id }),
    );
  });

  it('U3 refuses a second assignment', async () => {
    const payment = await receipt();
    await deposits.assign(
      payment.id,
      { expectedVersion: 1, depositBankAccountId: world.bankAccounts.primary },
      randomUUID(),
    );
    await expect(
      deposits.assign(
        payment.id,
        { expectedVersion: 2, depositBankAccountId: world.bankAccounts.secondary },
        randomUUID(),
      ),
    ).rejects.toMatchObject({ status: 409, response: { code: 'DEPOSIT_ALREADY_ASSIGNED' } });
    expect(await eventCount(payment.id, 'finance.receipt.deposit_assigned')).toBe(1);
  });

  it('U4 refuses an account in another currency', async () => {
    const payment = await receipt();
    await expect(
      deposits.assign(
        payment.id,
        { expectedVersion: 1, depositBankAccountId: world.bankAccounts.usd },
        randomUUID(),
      ),
    ).rejects.toMatchObject({ status: 409, response: { code: 'DEPOSIT_ACCOUNT_CURRENCY' } });
  });

  it('U5 refuses a retired, unknown or hidden account', async () => {
    const payment = await receipt();
    const [retiredCash] = await withTx(world.db, world.scope, world.caller.current().actor, (tx) =>
      tx
        .insert(cashAccounts)
        .values({
          ...world.scope,
          name: `Retired cash ${randomUUID()}`,
          currency: 'NPR',
          status: 'retired',
          retiredAt: new Date(),
        })
        .returning({ id: cashAccounts.id }),
    );
    await expect(
      deposits.assign(
        payment.id,
        { expectedVersion: 1, depositCashAccountId: retiredCash!.id },
        randomUUID(),
      ),
    ).rejects.toMatchObject({ status: 422, response: { code: 'BANK_ACCOUNT_INVALID' } });
    await expect(
      deposits.assign(
        payment.id,
        { expectedVersion: 1, depositBankAccountId: randomUUID() },
        randomUUID(),
      ),
    ).rejects.toMatchObject({ status: 422, response: { code: 'BANK_ACCOUNT_INVALID' } });

    await withTx(world.db, world.scope, world.caller.current().actor, async (tx) => {
      await tx
        .update(companyBankAccounts)
        .set({
          isPayrollAccount: true,
          payrollMarkedBy: world.users.founder,
          payrollMarkedAt: new Date(),
        })
        .where(eq(companyBankAccounts.id, world.bankAccounts.primary));
    });
    await expect(
      deposits.assign(
        payment.id,
        { expectedVersion: 1, depositBankAccountId: world.bankAccounts.primary },
        randomUUID(),
      ),
    ).rejects.toMatchObject({ status: 422, response: { code: 'BANK_ACCOUNT_INVALID' } });
    await withTx(world.db, world.scope, world.caller.current().actor, async (tx) => {
      await tx
        .update(companyBankAccounts)
        .set({ isPayrollAccount: false, payrollMarkedBy: null, payrollMarkedAt: null })
        .where(eq(companyBankAccounts.id, world.bankAccounts.primary));
    });
  });

  it('U6 undoes the deposit move when an assigned receipt is reversed', async () => {
    const assigned = await receipt();
    const unassigned = await receipt();
    await seedCreditItem(assigned.id);
    await seedCreditItem(unassigned.id);
    await deposits.assign(
      assigned.id,
      { expectedVersion: 1, depositBankAccountId: world.bankAccounts.primary },
      randomUUID(),
    );
    const authz = { assert: () => undefined } as unknown as AuthzService;
    const payments = new PaymentsService(
      world.db,
      authz,
      {} as MoneyService,
      {} as NumberingService,
      new AuditService(world.db),
      ledger,
      { notifyRole: () => Promise.resolve() } as unknown as NotifyService,
    );
    const actor = world.caller.current().actor;
    await payments.reverseVerified(
      world.scope,
      actor,
      assigned.id,
      { expectedVersion: 2, reason: 'Customer receipt reversed' },
      randomUUID(),
    );
    await payments.reverseVerified(
      world.scope,
      actor,
      unassigned.id,
      { expectedVersion: 1, reason: 'Unassigned receipt reversed' },
      randomUUID(),
    );
    const reversed = await world.ownerPool.query<{ payload: Record<string, unknown> }>(
      'SELECT payload FROM app.posting_events WHERE source_type = $1 AND source_id = $2 AND event = $3',
      ['payment', assigned.id, 'finance.receipt.deposit_reversed'],
    );
    expect(reversed.rows[0]?.payload).toMatchObject({
      reverses: { eventType: 'finance.receipt.deposit_assigned', sourceId: assigned.id },
    });
    expect(await eventCount(unassigned.id, 'finance.receipt.deposit_reversed')).toBe(0);
  });
});
