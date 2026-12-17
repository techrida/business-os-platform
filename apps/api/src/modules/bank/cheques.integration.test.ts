import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import type { RegisterChequeBody } from '@bos/contracts';
import {
  createParty,
  payments,
  payoutLines,
  payouts,
  paymentRequests,
  vendorBankAccounts,
} from '@bos/db';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../platform/audit/audit.service';
import { AuthzService } from '../../platform/authz/authz.service';
import { withTx } from '../../platform/db/tx';
import { updateVersioned } from '../../platform/db/idempotency';
import { NotifyService } from '../../platform/notify/notify.service';
import type { MoneyService } from '../../platform/settings/money.service';
import type { NumberingService } from '../../platform/settings/numbering.service';
import { PaymentsService } from '../payments/payments.service';
import { LedgerService } from '../ledger/ledger.service';
import type { PayoutsService } from '../payouts/payouts.service';
import { as, bankWorld, closeBankWorld, type BankWorld } from './test/harness';
import { ChequesService } from './cheques.service';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let world: BankWorld;
let cheques: ChequesService;
let customerId = '';
const ledger = new LedgerService();
const notify = { notifyRole: vi.fn(() => Promise.resolve()) } as unknown as NotifyService;

function serviceFor(w: BankWorld, payoutReverse = vi.fn(() => Promise.resolve())): ChequesService {
  const authz = { assert: vi.fn(() => undefined) } as unknown as AuthzService;
  const paymentsService = new PaymentsService(
    w.db,
    authz,
    {} as MoneyService,
    {} as NumberingService,
    new AuditService(w.db),
    ledger,
    notify,
  );
  const payoutsService = { reverse: payoutReverse } as unknown as PayoutsService;
  return new ChequesService(
    w.db,
    w.caller,
    new AuditService(w.db),
    paymentsService,
    payoutsService,
  );
}

beforeAll(async () => {
  world = await bankWorld();
  customerId = (
    await createParty(world.appPool, {
      tenantId: world.scope.tenantId,
      organizationId: world.scope.organizationId,
      kind: 'customer',
    })
  ).partyId;
  cheques = serviceFor(world);
});

beforeEach(() => {
  as(world, 'accountant');
  vi.clearAllMocks();
});

afterAll(async () => {
  if (world) await closeBankWorld(world);
});

const issued = (over: Partial<RegisterChequeBody> = {}): RegisterChequeBody => ({
  direction: 'issued',
  bankAccountId: world.bankAccounts.primary,
  chequeNo: `F17-${randomUUID().slice(0, 8)}`,
  chequeDate: '2026-12-05',
  amount: '125.00',
  currency: 'NPR',
  partyName: 'Vendor Pvt Ltd',
  ...over,
});

async function auditCount(entityId: string, action: string): Promise<number> {
  const result = await world.ownerPool.query<{ count: string }>(
    'SELECT count(*)::text AS count FROM audit.audit_events WHERE entity_id = $1 AND action = $2',
    [entityId, action],
  );
  return Number(result.rows[0]?.count ?? 0);
}

async function makeReceipt() {
  const now = new Date();
  const token = randomUUID().replaceAll('-', '').slice(0, 10);
  const [row] = await withTx(world.db, world.scope, world.caller.current().actor, (tx) =>
    tx
      .insert(payments)
      .values({
        ...world.scope,
        customerPartyId: customerId,
        status: 'verified',
        method: 'cheque',
        currency: 'NPR',
        amount: '125.00',
        tdsWithheld: '0.00',
        receivedOn: '2026-12-03',
        fxRate: '1.000000',
        amountNpr: '125.00',
        tdsNpr: '0.00',
        submittedBy: world.users.accountant,
        channel: 'staff',
        verifiedBy: world.users.finance,
        verifiedAt: now,
        number: `RCPT-F17-${token}-00001`,
        seq: 1,
        fiscalYear: `2083/84-${token}`,
      })
      .returning({ id: payments.id }),
  );
  await withTx(world.db, world.scope, world.caller.current().actor, (tx) =>
    ledger.openItem(tx, world.scope, world.caller.current().actor, {
      side: 'receivable',
      direction: 'credit',
      partyId: customerId,
      sourceType: 'payment',
      sourceId: row!.id,
      currency: 'NPR',
      amount: '125.00',
      amountNpr: '125.00',
      fxRate: '1',
      documentDate: '2026-12-03',
      accountingDate: '2026-12-03',
    }),
  );
  return row!.id;
}

async function makePayout(status: 'recorded' | 'confirmed'): Promise<string> {
  const party = (
    await createParty(world.appPool, {
      tenantId: world.scope.tenantId,
      organizationId: world.scope.organizationId,
      kind: 'vendor',
    })
  ).partyId;
  const token = randomUUID().replaceAll('-', '').slice(0, 9);
  const pan = String(600_000_000 + Math.floor(Math.random() * 100_000_000));
  await withTx(world.db, world.scope, world.caller.current().actor, async (tx) => {
    await tx.execute(sql`INSERT INTO app.vendors (id, tenant_id, legal_name, pan, status, created_by, approved_by)
      VALUES (${party}, ${world.scope.tenantId}, ${`F17 Vendor ${token}`}, ${pan}, 'approved',
              ${world.users.accountant}, ${world.users.finance})`);
    await tx.execute(sql`INSERT INTO app.vendor_accounts (tenant_id, organization_id, vendor_id, active)
      VALUES (${world.scope.tenantId}, ${world.scope.organizationId}, ${party}, true)`);
  });
  const [vendorBank] = await withTx(world.db, world.scope, world.caller.current().actor, (tx) =>
    tx
      .insert(vendorBankAccounts)
      .values({
        tenantId: world.scope.tenantId,
        vendorId: party,
        bankName: 'Fixture Bank',
        accountName: 'Fixture Vendor',
        accountNumberEnc: Buffer.from([0]),
        accountFingerprint: `f17-${randomUUID()}`,
        last4: '4321',
        proposedBy: world.users.accountant,
        proposedVia: 'staff',
      })
      .returning({ id: vendorBankAccounts.id }),
  );
  const [request] = await withTx(world.db, world.scope, world.caller.current().actor, (tx) =>
    tx
      .insert(paymentRequests)
      .values({
        ...world.scope,
        vendorId: party,
        paymentType: 'settlement',
        currency: 'NPR',
        totalAmount: '125.00',
        fromBankAccountId: world.bankAccounts.primary,
        vendorBankAccountId: vendorBank!.id,
        bankLast4: '4321',
        status: 'approved',
        requestedBy: world.users.accountant,
      })
      .returning({ id: paymentRequests.id }),
  );
  const [payout] = await withTx(world.db, world.scope, world.caller.current().actor, async (tx) => {
    const { item } = await ledger.openItem(tx, world.scope, world.caller.current().actor, {
      side: 'payable',
      direction: 'credit',
      partyId: party,
      sourceType: 'vendor_bill',
      sourceId: randomUUID(),
      currency: 'NPR',
      amount: '125.00',
      amountNpr: '125.00',
      fxRate: '1',
      documentDate: '2026-12-05',
      accountingDate: '2026-12-05',
    });
    const [inserted] = await tx
      .insert(payouts)
      .values({
        ...world.scope,
        payeeKind: 'vendor',
        vendorId: party,
        paymentRequestId: request!.id,
        method: 'cheque',
        fromBankAccountId: world.bankAccounts.primary,
        currency: 'NPR',
        amount: '125.00',
        paidOn: '2026-12-05',
        recordedBy: world.users.accountant,
      })
      .returning({ id: payouts.id });
    await tx.insert(payoutLines).values({
      ...world.scope,
      payoutId: inserted!.id,
      lineNo: 1,
      sourceKind: 'open_item',
      openItemId: item.id,
      amount: '125.00',
    });
    if (status === 'confirmed') {
      await tx
        .update(payouts)
        .set({
          number: `PV-F17-${token}`,
          seq: 1,
          fiscalYear: `2083/84-${token}`,
          confirmedBy: world.users.finance,
          confirmedAt: new Date(),
          fxRate: '1.000000',
          amountNpr: '125.00',
          status: 'confirmed',
        })
        .where(eq(payouts.id, inserted!.id));
    }
    return [inserted];
  });
  return payout!.id;
}

describe('cheques', () => {
  it('Q1 registers an issued cheque and audits it', async () => {
    const cheque = await cheques.register(issued(), randomUUID());
    expect(cheque).toMatchObject({ status: 'open', direction: 'issued', amount: '125.00' });
    expect(await auditCount(cheque.id, 'bank.cheque.registered')).toBe(1);
  });

  it('Q2 lists cheques with the bank account name and filters', async () => {
    const cheque = await cheques.register(issued(), randomUUID());
    const result = await cheques.list({
      direction: 'issued',
      bankAccountId: world.bankAccounts.primary,
      limit: 25,
      offset: 0,
    });
    expect(result.items).toContainEqual(
      expect.objectContaining({ id: cheque.id, bankAccountName: 'F17 primary bank' }),
    );
    expect(result.total).toBeGreaterThanOrEqual(1);
  });

  it('Q3 clears an open cheque once', async () => {
    const cheque = await cheques.register(issued(), randomUUID());
    const cleared = await cheques.clear(
      cheque.id,
      { expectedVersion: 1, clearedOn: '2026-12-05' },
      randomUUID(),
    );
    expect(cleared).toMatchObject({ status: 'cleared', clearedOn: '2026-12-05', version: 2 });
    await expect(
      cheques.clear(cheque.id, { expectedVersion: 2, clearedOn: '2026-12-06' }, randomUUID()),
    ).rejects.toMatchObject({
      status: 409,
      response: { code: 'invalid_transition' },
    });
  });

  it('Q4 marks a cheque stale and records the reason in audit', async () => {
    const cheque = await cheques.register(issued(), randomUUID());
    await cheques.cancel(
      cheque.id,
      { expectedVersion: 1, status: 'stale', reason: 'Statement confirmed it will not clear' },
      randomUUID(),
    );
    expect(await auditCount(cheque.id, 'bank.cheque.cancelled')).toBe(1);
    const audit = await world.ownerPool.query<{ meta: Record<string, unknown> }>(
      'SELECT meta FROM audit.audit_events WHERE entity_id = $1 AND action = $2',
      [cheque.id, 'bank.cheque.cancelled'],
    );
    expect(audit.rows[0]?.meta).toMatchObject({ reason: 'Statement confirmed it will not clear' });
  });

  it('Q5 bounces a received cheque and reverses its verified receipt', async () => {
    const paymentId = await makeReceipt();
    const cheque = await cheques.register(
      issued({ direction: 'received', paymentId, chequeNo: `RCV-${randomUUID().slice(0, 8)}` }),
      randomUUID(),
    );
    const payment = await withTx(
      world.db,
      world.scope,
      world.caller.current().actor,
      async (tx) => (await tx.select().from(payments).where(eq(payments.id, paymentId)))[0],
    );
    const authz = { assert: vi.fn(() => undefined) } as unknown as AuthzService;
    const paymentService = new PaymentsService(
      world.db,
      authz,
      {} as MoneyService,
      {} as NumberingService,
      new AuditService(world.db),
      ledger,
      notify,
    );
    const service = new ChequesService(
      world.db,
      world.caller,
      new AuditService(world.db),
      paymentService,
      { reverse: vi.fn() } as unknown as PayoutsService,
    );
    const bounced = await service.bounce(
      cheque.id,
      { expectedVersion: 1, reason: 'Customer bank returned the cheque' },
      randomUUID(),
    );
    expect(bounced.status).toBe('bounced');
    const finalPayment = await withTx(
      world.db,
      world.scope,
      world.caller.current().actor,
      async (tx) => (await tx.select().from(payments).where(eq(payments.id, paymentId)))[0],
    );
    expect(payment?.version).toBe(1);
    expect(finalPayment?.status).toBe('reversed');
    const event = await world.ownerPool.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM app.posting_events WHERE source_type = 'payment' AND source_id = $1 AND event = 'payment_reversed'",
      [paymentId],
    );
    expect(Number(event.rows[0]?.count)).toBe(1);
  });

  it('Q6 bounces an issued cheque and reverses its confirmed payout in the same transaction', async () => {
    const payoutId = await makePayout('confirmed');
    const cheque = await cheques.register(
      issued({ payoutId, chequeNo: `OUT-${randomUUID().slice(0, 8)}` }),
      randomUUID(),
    );
    const reverse = vi.fn(async (...args: Parameters<PayoutsService['reverse']>) => {
      const [tx, scope, actor, id, input] = args;
      expect(tx).toBeDefined();
      expect(scope).toEqual(world.scope);
      await updateVersioned(tx, payouts, id, input.expectedVersion, {
        status: 'reversed',
        reversalReason: input.reason,
        reversedBy: actor.id,
        reversedAt: new Date(),
        updatedAt: new Date(),
      });
    });
    const service = serviceFor(world, reverse as never);
    as(world, 'finance');
    const result = await service.bounce(
      cheque.id,
      { expectedVersion: 1, reason: 'Cheque returned' },
      randomUUID(),
    );
    expect(result.status).toBe('bounced');
    const reverseCall = reverse.mock.calls[0];
    expect(reverseCall?.[3]).toBe(payoutId);
    expect(reverseCall?.[4].expectedVersion).toBe(1);
    expect(reverseCall?.[4].reason).toContain('Cheque OUT-');
    const payout = await withTx(
      world.db,
      world.scope,
      world.caller.current().actor,
      async (tx) => (await tx.select().from(payouts).where(eq(payouts.id, payoutId)))[0],
    );
    expect(payout?.status).toBe('reversed');
  });

  it('Q7 refuses to bounce a cheque whose payout was not confirmed', async () => {
    const payoutId = await makePayout('recorded');
    const cheque = await cheques.register(
      issued({ payoutId, chequeNo: `WAIT-${randomUUID().slice(0, 8)}` }),
      randomUUID(),
    );
    const reverse = vi.fn();
    const service = serviceFor(world, reverse as never);
    as(world, 'finance');
    await expect(
      service.bounce(cheque.id, { expectedVersion: 1, reason: 'Not confirmed' }, randomUUID()),
    ).rejects.toMatchObject({
      status: 409,
      response: { code: 'CHEQUE_SOURCE_NOT_REVERSIBLE' },
    });
    expect(reverse).not.toHaveBeenCalled();
    const row = await withTx(
      world.db,
      world.scope,
      world.caller.current().actor,
      async (tx) => (await tx.select().from(payouts).where(eq(payouts.id, payoutId)))[0],
    );
    expect(row?.status).toBe('recorded');
  });

  it('Q8 links only a matching recorded payout and writes back the payout cheque id', async () => {
    const payoutId = await makePayout('recorded');
    await expect(
      cheques.register(
        issued({ payoutId, amount: '126.00', chequeNo: `BAD-${randomUUID().slice(0, 8)}` }),
        randomUUID(),
      ),
    ).rejects.toMatchObject({ status: 422, response: { code: 'BANK_ACCOUNT_INVALID' } });
    const cheque = await cheques.register(
      issued({ payoutId, chequeNo: `GOOD-${randomUUID().slice(0, 8)}` }),
      randomUUID(),
    );
    expect(cheque.payoutId).toBe(payoutId);
    const payout = await withTx(
      world.db,
      world.scope,
      world.caller.current().actor,
      async (tx) => (await tx.select().from(payouts).where(eq(payouts.id, payoutId)))[0],
    );
    expect(payout?.chequeId).toBe(cheque.id);
    expect(payout?.version).toBe(1);
  });
});
