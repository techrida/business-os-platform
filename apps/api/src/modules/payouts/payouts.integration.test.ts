// Integration tests of payments made (P7 unit F11, tests I1 to I25) on a real Postgres (Testcontainers, needs Docker).
// Real: migrations as bos_owner, queries as bos_app (the payout CHECKs, the deferred line-sum trigger, the guard and
// the ledger triggers run), PayoutsService with VendorPayeeHandler, PayoutReadService, LedgerService, NumberingService,
// MoneyService, AuditService, EventsService, NotifyService (real bell rows), VendorBillsService (create and void) and
// the role tables the sole-eligible rule reads. Faked: the request caller and authz.assert (the real pure can()), the
// role directory behind notifyRole, the fx age setting.
// Fixtures follow vendor-bills-void.integration.test.ts: a bill is created as a draft through VendorBillsService, then
// approved, numbered and posted by hand (its payable credit item opened through LedgerService.openItem, the call the
// posting unit makes); payment requests are approved rows written in SQL. A bill is one exempt line of 1,000.00, so
// its payable total equals the request line (I11, I12).
// Run: pnpm --filter @bos/api exec vitest run src/modules/payouts/payouts.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import type { RecordPayoutBody, RoleKey } from '@bos/contracts';
import {
  bankReconciliations,
  createCompanyBankAccount,
  fiscalPeriods,
  fiscalYears,
  glBooks,
  paymentRequests,
  payoutProofs,
  payouts,
} from '@bos/db';
import { bsPeriodsOf, bsYearRange, fiscalYearOf } from '@bos/locale';
import { HttpException } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../platform/audit/audit.service';
import type { Db, DbTransaction } from '../../platform/db/db.module';
import { systemActor, withTx, type TxScope } from '../../platform/db/tx';
import { DocumentsService } from '../../platform/documents/documents.service';
import { grantsOf } from '../../testing/test/principal';
import { seedMatchedReconciliation } from '../bank/test/harness';
import type { LedgerService } from '../ledger/ledger.service';
import { PaymentRequestsService } from '../payables/payment-requests/payment-requests.service';
import {
  drizzlePayoutHeadLoader,
  drizzlePayoutProofFrozen,
  PayoutDocumentOwnerPolicy,
} from './payout-owner.policy';
import { kathmanduDay } from './payout.rules';
import {
  bodyOf,
  codeOf,
  createPayoutsWorldHarness,
  httpErrorOf,
  type PayoutBill as Bill,
  type PayoutRequest as Request,
  type PayoutWorld as World,
} from './test/harness';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 180_000 });

const now = new Date('2026-11-09T04:00:00Z');
const PAID_ON = '2026-11-20';

let h: Awaited<ReturnType<typeof createPayoutsWorldHarness>>;
let ownerPool: Pool;
let appPool: Pool;
let db: Db;
let ledger: LedgerService;
let A: World;
let F: World;
let U: Awaited<ReturnType<typeof createPayoutsWorldHarness>>['U'];
let FU: Awaited<ReturnType<typeof createPayoutsWorldHarness>>['FU'];

const payoutsAs = (...args: Parameters<typeof h.payoutsAs>) => h.payoutsAs(...args);
const billsAs = (...args: Parameters<typeof h.billsAs>) => h.billsAs(...args);
const staffIn = (...args: Parameters<typeof h.staffIn>) => h.staffIn(...args);
const vendor = (...args: Parameters<typeof h.vendor>) => h.vendor(...args);
const approvedBill = (...args: Parameters<typeof h.approvedBill>) => h.approvedBill(...args);
const requestFor = (...args: Parameters<typeof h.requestFor>) => h.requestFor(...args);
const payable = (...args: Parameters<typeof h.payable>) => h.payable(...args);
const proof = (...args: Parameters<typeof h.proof>) => h.proof(...args);
const recordBody = (...args: Parameters<typeof h.recordBody>) => h.recordBody(...args);
const payoutRow = (...args: Parameters<typeof h.payoutRow>) => h.payoutRow(...args);
const billStatus = (...args: Parameters<typeof h.billStatus>) => h.billStatus(...args);
const requestStatus = (...args: Parameters<typeof h.requestStatus>) => h.requestStatus(...args);
const auditActions = (...args: Parameters<typeof h.auditActions>) => h.auditActions(...args);
const postingEventsOf = (...args: Parameters<typeof h.postingEventsOf>) =>
  h.postingEventsOf(...args);
const callerFor = (...args: Parameters<typeof h.callerFor>) => h.callerFor(...args);

const exec = (scope: TxScope, q: ReturnType<typeof sql>) =>
  withTx(db, scope, systemActor('test'), async (tx) => await tx.execute(q));
const read = <T>(fn: (tx: DbTransaction) => Promise<T>, scope: TxScope = A.scope) =>
  withTx(db, scope, systemActor('test'), async (tx) => await fn(tx));

beforeAll(async () => {
  h = await createPayoutsWorldHarness({ rls: true, now, paidOn: PAID_ON, withDocuments: true });
  ownerPool = h.ownerPool;
  appPool = h.appPool;
  db = h.db;
  ledger = h.ledger;
  A = h.A;
  F = h.F;
  U = h.U;
  FU = h.FU;
});
void grantsOf;

afterAll(async () => {
  await h?.close();
});

async function matchPayoutInApprovedReconciliation(payoutId: string): Promise<string> {
  return read((tx) =>
    seedMatchedReconciliation(tx, {
      scope: A.scope,
      bankAccountId: A.bank,
      sourceType: 'vendor_payment',
      sourceId: payoutId,
      date: PAID_ON,
      status: 'approved',
      preparedBy: U.acct,
      createdBy: U.fin,
      approvedAt: now,
      snapshot: { difference: '0.00' },
      prefix: 'PAYOUT-RECON',
    }),
  );
}

const openOf = async (itemId: string, w: World = A) =>
  (await read((tx) => ledger.openAmounts(tx, w.scope, [itemId]), w.scope)).get(itemId);

/** The users with a bell row of `dedupeKey`. */
async function bellUsers(dedupeKey: string): Promise<string[]> {
  const { rows } = await ownerPool.query<{ user_id: string }>(
    'SELECT user_id FROM app.notifications WHERE dedupe_key = $1 ORDER BY user_id',
    [dedupeKey],
  );
  return rows.map((r) => r.user_id);
}
async function domainEventCount(type: string, entityId: string): Promise<number> {
  const { rows } = await ownerPool.query<{ n: number }>(
    'SELECT count(*)::int AS n FROM app.domain_events WHERE type = $1 AND entity_id = $2',
    [type, entityId],
  );
  return rows[0]!.n;
}
const payoutsOfRequest = (requestId: string) =>
  read((tx) => tx.select().from(payouts).where(eq(payouts.paymentRequestId, requestId)));

/** AC-3: the bill's open amount is its payable total less the lines of confirmed payouts on its item. */
async function expectReconciled(bill: Bill, w: World = A): Promise<void> {
  const { rows } = await exec(
    w.scope,
    sql`SELECT (vb.payable_total - coalesce((
              SELECT sum(pl.amount) FROM app.payout_lines pl
              JOIN app.payouts p ON p.tenant_id = pl.tenant_id AND p.organization_id = pl.organization_id
                AND p.id = pl.payout_id
              WHERE pl.open_item_id = ${bill.openItemId} AND p.status = 'confirmed'), 0))::numeric(18, 2)::text
              AS expected
        FROM app.vendor_bills vb WHERE vb.id = ${bill.billId}`,
  );
  expect(await openOf(bill.openItemId, w)).toBe((rows[0] as { expected: string }).expected);
}

// ---------------------------------------------------------------------------------------- record and update

describe('record and update', () => {
  it('I1 an accountant reads the approved request and records a part payment', async () => {
    const { bill, req } = await payable();
    expect(grantsOf('accountant').has('payables.payment.request')).toBe(false);
    const request = await requestsAs(U.acct, 'accountant').get(req.requestId);
    expect(request).toMatchObject({ id: req.requestId, status: 'approved' });
    const p = await proof(req.requestId);

    const recorded = await payoutsAs(U.acct, 'accountant').record(
      recordBody(req, '400.00', { proofDocumentIds: [p] }),
      randomUUID(),
    );

    expect(recorded).toMatchObject({
      status: 'recorded',
      amount: '400.00',
      number: null,
      recordedBy: U.acct,
      paymentRequestId: req.requestId,
      proofDocumentIds: [p],
    });
    const row = await payoutRow(recorded.id);
    expect(row.payeeBankLast4).toBe('4321');
    expect(row.fromBankAccountId).toBe(A.bank);
    expect(await auditActions(recorded.id)).toContain('payables.payout.recorded');
    expect(await bellUsers(`payout:${recorded.id}:recorded`)).toEqual([U.fin, U.fin2].sort());
    // Recording moves no money: the bill, the request and the open amount are unchanged.
    expect(await billStatus(bill.billId)).toBe('approved');
    expect(await requestStatus(req.requestId)).toBe('approved');
    expect(await openOf(bill.openItemId)).toBe('1000.00');
  });

  it('I2 a request that is not payable is refused', async () => {
    const v = await vendor();
    const bill = await approvedBill(v);
    const pending = await requestFor(v, [{ openItemId: bill.openItemId, amount: '1000.00' }], {
      status: 'pending_approval',
    });
    const e1 = await httpErrorOf(
      payoutsAs(U.acct, 'accountant').record(recordBody(pending, '100.00'), randomUUID()),
    );
    expect(e1.getStatus()).toBe(409);
    expect(codeOf(e1)).toBe('PAYMENT_REQUEST_NOT_PAYABLE');

    const bill2 = await approvedBill(v);
    const advance = await requestFor(v, [{ openItemId: bill2.openItemId, amount: '1000.00' }], {
      paymentType: 'advance',
      status: 'draft',
    });
    const e2 = await httpErrorOf(
      payoutsAs(U.acct, 'accountant').record(recordBody(advance, '100.00'), randomUUID()),
    );
    expect(e2.getStatus()).toBe(409);
    expect(codeOf(e2)).toBe('PAYMENT_REQUEST_NOT_PAYABLE');
    expect(await payoutsOfRequest(pending.requestId)).toHaveLength(0);
    expect(await payoutsOfRequest(advance.requestId)).toHaveLength(0);
  });

  it('I3 recording more than is left on the request line is refused', async () => {
    const { req } = await payable();
    const service = payoutsAs(U.acct, 'accountant');
    const first = await service.record(recordBody(req, '600.00'), randomUUID());
    expect(first.status).toBe('recorded');

    const e = await httpErrorOf(service.record(recordBody(req, '500.00'), randomUUID()));
    expect(e.getStatus()).toBe(409);
    expect(codeOf(e)).toBe('PAYOUT_EXCEEDS_REQUEST');
    expect(bodyOf(e).details).toMatchObject({
      paymentRequestLineId: req.lineIds[0],
      left: '400.00',
    });
    expect(await payoutsOfRequest(req.requestId)).toHaveLength(1);
  });

  it('I4 bad lines are refused', async () => {
    const { req } = await payable();
    const other = await payable();
    const service = payoutsAs(U.acct, 'accountant');
    const cases: RecordPayoutBody['lines'][] = [
      [
        {
          sourceKind: 'payment_request_line',
          paymentRequestLineId: other.req.lineIds[0],
          amount: '100.00',
        },
      ],
      [
        {
          sourceKind: 'payment_request_line',
          paymentRequestLineId: req.lineIds[0],
          amount: '100.00',
        },
        {
          sourceKind: 'payment_request_line',
          paymentRequestLineId: req.lineIds[0],
          amount: '100.00',
        },
      ],
      [{ sourceKind: 'open_item', openItemId: other.bill.openItemId, amount: '100.00' }],
    ];
    for (const lines of cases) {
      const e = await httpErrorOf(
        service.record(recordBody(req, '100.00', { lines }), randomUUID()),
      );
      expect(e.getStatus(), JSON.stringify(lines)).toBe(422);
      expect(codeOf(e), JSON.stringify(lines)).toBe('PAYOUT_LINES_INVALID');
    }
    expect(await payoutsOfRequest(req.requestId)).toHaveLength(0);
  });

  it('I5 the paying account must be active and in the request currency', async () => {
    const { req } = await payable();
    const usd = await createCompanyBankAccount(appPool, {
      ...A.scope,
      name: 'Dollar account',
      last4: 'USD1',
      currency: 'USD',
    });
    const retired = await createCompanyBankAccount(appPool, {
      ...A.scope,
      name: 'Closed account',
      last4: 'RT01',
      status: 'retired',
    });
    const service = payoutsAs(U.acct, 'accountant');

    const e1 = await httpErrorOf(
      service.record(recordBody(req, '100.00', { fromBankAccountId: usd.id }), randomUUID()),
    );
    expect(e1.getStatus()).toBe(409);
    expect(codeOf(e1)).toBe('PAYOUT_ACCOUNT_CURRENCY');

    const e2 = await httpErrorOf(
      service.record(recordBody(req, '100.00', { fromBankAccountId: retired.id }), randomUUID()),
    );
    expect(e2.getStatus()).toBe(422);
    expect(codeOf(e2)).toBe('BANK_ACCOUNT_INVALID');
    expect(await payoutsOfRequest(req.requestId)).toHaveLength(0);
  });

  it('I6 a bank reference is used once per account', async () => {
    const { req } = await payable();
    const service = payoutsAs(U.acct, 'accountant');
    const first = await service.record(
      recordBody(req, '100.00', { bankReference: 'TX 123' }),
      randomUUID(),
    );

    const e = await httpErrorOf(
      service.record(recordBody(req, '100.00', { bankReference: 'tx  123' }), randomUUID()),
    );
    expect(e.getStatus()).toBe(409);
    expect(codeOf(e)).toBe('DUPLICATE_BANK_REFERENCE');
    expect(bodyOf(e).details).toEqual({ payoutId: first.id });

    await service.withdraw(first.id, { expectedVersion: first.version }, randomUUID());
    const second = await service.record(
      recordBody(req, '100.00', { bankReference: 'tx  123' }),
      randomUUID(),
    );
    expect(second.status).toBe('recorded');
  });

  it('I7 a replay with the same idempotency key returns the same payout', async () => {
    const { req } = await payable();
    const service = payoutsAs(U.acct, 'accountant');
    const key = randomUUID();
    const body = recordBody(req, '250.00');
    const first = await service.record(body, key);
    const replay = await service.record(body, key);
    expect(replay.id).toBe(first.id);
    expect(await payoutsOfRequest(req.requestId)).toHaveLength(1);
  });

  it('I8 the recorder updates a recorded payout', async () => {
    const { req } = await payable();
    const recorder = payoutsAs(U.fin, 'finance');
    const recorded = await recorder.record(recordBody(req, '400.00'), randomUUID());
    expect(recorded.version).toBe(1);

    const updated = await recorder.update(
      recorded.id,
      { expectedVersion: 1, payout: recordBody(req, '300.00') },
      randomUUID(),
    );
    expect(updated).toMatchObject({ status: 'recorded', version: 2, amount: '300.00' });
    expect(updated.lines.map((l) => l.amount)).toEqual(['300.00']);
    expect(await auditActions(recorded.id)).toContain('payables.payout.updated');

    const stale = await httpErrorOf(
      recorder.update(
        recorded.id,
        { expectedVersion: 1, payout: recordBody(req, '200.00') },
        randomUUID(),
      ),
    );
    expect(stale.getStatus()).toBe(409);
    expect(codeOf(stale)).toBe('conflict');

    const other = await httpErrorOf(
      payoutsAs(U.fin2, 'finance').update(
        recorded.id,
        { expectedVersion: 2, payout: recordBody(req, '200.00') },
        randomUUID(),
      ),
    );
    expect(other.getStatus()).toBe(403);
    expect(bodyOf(other).reason).toBe('not_recorder');
    expect((await payoutRow(recorded.id)).amount).toBe('300.00');
  });
});

// ---------------------------------------------------------------------------------------- confirm

describe('confirm', () => {
  it('I9 the recorder cannot confirm', async () => {
    const { req } = await payable();
    const service = payoutsAs(U.fin, 'finance');
    const recorded = await service.record(
      recordBody(req, '400.00', { proofDocumentIds: [await proof(req.requestId)] }),
      randomUUID(),
    );

    const e = await httpErrorOf(
      service.confirmCommand(recorded.id, { expectedVersion: 1 }, randomUUID()),
    );
    expect(e.getStatus()).toBe(403);
    expect(bodyOf(e).reason).toBe('separation_of_duties');
    expect((await payoutRow(recorded.id)).status).toBe('recorded');
  });

  it('I10 confirm needs a clean proof', async () => {
    const { req } = await payable();
    const recorder = payoutsAs(U.acct, 'accountant');
    const confirmer = payoutsAs(U.fin, 'finance');

    const bare = await recorder.record(recordBody(req, '100.00'), randomUUID());
    const e1 = await httpErrorOf(
      confirmer.confirmCommand(bare.id, { expectedVersion: 1 }, randomUUID()),
    );
    expect(e1.getStatus()).toBe(409);
    expect(codeOf(e1)).toBe('PAYOUT_PROOF_REQUIRED');

    const scanning = await recorder.record(
      recordBody(req, '100.00', {
        proofDocumentIds: [await proof(req.requestId, 'quarantined')],
      }),
      randomUUID(),
    );
    const e2 = await httpErrorOf(
      confirmer.confirmCommand(scanning.id, { expectedVersion: 1 }, randomUUID()),
    );
    expect(e2.getStatus()).toBe(409);
    expect(codeOf(e2)).toBe('PAYOUT_PROOF_REQUIRED');
    expect((await payoutRow(scanning.id)).status).toBe('recorded');
  });

  it('I13 confirm refuses a line larger than the bill open amount', async () => {
    const { v, bill, req } = await payable();
    // A vendor debit note of 700 allocated against the bill leaves 300 open.
    await withTx(db, A.scope, systemActor('test'), async (tx) => {
      const { item } = await ledger.openItem(tx, A.scope, systemActor('test'), {
        side: 'payable',
        direction: 'debit',
        partyId: v.vendorId,
        sourceType: 'vendor_debit_note',
        sourceId: bill.billId,
        currency: 'NPR',
        amount: '700.00',
        amountNpr: '700.00',
        fxRate: '1',
        accountingDate: '2026-11-10',
        documentDate: '2026-11-10',
      });
      await ledger.allocate(tx, A.scope, systemActor('test'), {
        debitItemId: item.id,
        creditItemId: bill.openItemId,
        amount: '700.00',
        accountingDate: '2026-04-01',
      });
    });
    const recorded = await payoutsAs(U.acct, 'accountant').record(
      recordBody(req, '400.00', { proofDocumentIds: [await proof(req.requestId)] }),
      randomUUID(),
    );

    const e = await httpErrorOf(
      payoutsAs(U.fin, 'finance').confirmCommand(recorded.id, { expectedVersion: 1 }, randomUUID()),
    );
    expect(e.getStatus()).toBe(409);
    expect(codeOf(e)).toBe('PAYOUT_EXCEEDS_OPEN_ITEM');
    expect(bodyOf(e).details).toMatchObject({ openItemId: bill.openItemId, open: '300.00' });
    expect((await payoutRow(recorded.id)).status).toBe('recorded');
    expect(await openOf(bill.openItemId)).toBe('300.00');
  });

  it('I14 the sole eligible Founder confirms their own payout with a reason', async () => {
    const { req } = await payable(F);
    const founder = payoutsAs(FU.founder, 'founder', F);
    const recorded = await founder.record(
      recordBody(req, '400.00', { proofDocumentIds: [await proof(req.requestId, 'clean', F)] }),
      randomUUID(),
    );

    const e = await httpErrorOf(
      founder.confirmCommand(recorded.id, { expectedVersion: 1 }, randomUUID()),
    );
    expect(e.getStatus()).toBe(422);
    expect(codeOf(e)).toBe('sole_eligible_reason_required');

    const confirmed = await founder.confirmCommand(
      recorded.id,
      { expectedVersion: 1, soleEligibleReason: 'Only person in the company' },
      randomUUID(),
    );
    expect(confirmed).toMatchObject({
      status: 'confirmed',
      confirmedBy: FU.founder,
      soleEligibleReason: 'Only person in the company',
    });
    expect((await payoutRow(recorded.id, F)).soleEligibleReason).toBe('Only person in the company');
  });

  it('I15 a Founder with another confirmer present cannot confirm their own payout', async () => {
    await staffIn(F, 'finance');
    const { req } = await payable(F);
    const founder = payoutsAs(FU.founder, 'founder', F);
    const recorded = await founder.record(
      recordBody(req, '400.00', { proofDocumentIds: [await proof(req.requestId, 'clean', F)] }),
      randomUUID(),
    );

    const e = await httpErrorOf(
      founder.confirmCommand(
        recorded.id,
        { expectedVersion: 1, soleEligibleReason: 'In a hurry' },
        randomUUID(),
      ),
    );
    expect(e.getStatus()).toBe(403);
    expect(bodyOf(e).reason).toBe('separation_of_duties');
    expect((await payoutRow(recorded.id, F)).status).toBe('recorded');
  });
});

// ---------------------------------------------------------------------------------------- a bill paid in two parts

describe('a bill paid in two parts, then one part reversed', () => {
  let bill: Bill;
  let req: Request;
  let firstProof = '';
  let first = '';
  let second = '';

  it('I11 a second person confirms a part payment', async () => {
    ({ bill, req } = await payable());
    firstProof = await proof(req.requestId);
    const recorded = await payoutsAs(U.acct, 'accountant').record(
      recordBody(req, '400.00', { proofDocumentIds: [firstProof] }),
      randomUUID(),
    );
    first = recorded.id;

    const confirmed = await payoutsAs(U.fin, 'finance').confirmCommand(
      first,
      { expectedVersion: 1 },
      randomUUID(),
    );

    expect(confirmed.status).toBe('confirmed');
    expect(confirmed.number).toMatch(/^PV-.+-\d{5}$/);
    expect(confirmed.amountNpr).toBe('400.00');
    expect(confirmed.confirmedBy).toBe(U.fin);
    expect(await billStatus(bill.billId)).toBe('partially_paid');
    expect(await requestStatus(req.requestId)).toBe('partially_paid');
    expect(await openOf(bill.openItemId)).toBe('600.00');
    expect(await postingEventsOf(first, 'vendor_payment_made')).toHaveLength(1);
    expect((await postingEventsOf(first, 'vendor_payment_made'))[0]!.sourceType).toBe(
      'vendor_payment',
    );
    expect(await auditActions(first)).toContain('payables.payout.confirmed');
    expect(await bellUsers(`payout:${first}:confirmed`)).toEqual([U.acct]);
    expect(await domainEventCount('payout.confirmed', first)).toBe(1);
    await expectReconciled(bill);
  });

  it('I23 the detail names the bill, the proofs and what is left', async () => {
    const detail = await payoutsAs(U.fin, 'finance').get(first);
    expect(detail.lines[0]!.label).toBe(bill.number);
    expect(detail.proofDocumentIds).toContain(firstProof);
    expect(detail.requestOutstanding).toBe('600.00');
  });

  it('I12 the rest is paid and confirmed', async () => {
    const recorded = await payoutsAs(U.acct, 'accountant').record(
      recordBody(req, '600.00', { proofDocumentIds: [await proof(req.requestId)] }),
      randomUUID(),
    );
    second = recorded.id;
    const confirmed = await payoutsAs(U.fin, 'finance').confirmCommand(
      second,
      { expectedVersion: 1 },
      randomUUID(),
    );
    expect(confirmed.status).toBe('confirmed');
    expect(await billStatus(bill.billId)).toBe('paid');
    expect(await requestStatus(req.requestId)).toBe('paid');
    expect(await openOf(bill.openItemId)).toBe('0.00');
    await expectReconciled(bill);
  });

  it('I18 reversal restores open amounts and statuses', async () => {
    const before = await payoutRow(second);
    const reversed = await payoutsAs(U.fin, 'finance').reverseCommand(
      second,
      { expectedVersion: before.version, reason: 'Bank returned the transfer' },
      randomUUID(),
    );
    expect(reversed.status).toBe('reversed');
    const row = await payoutRow(second);
    expect(row).toMatchObject({
      status: 'reversed',
      reversalReason: 'Bank returned the transfer',
      reversedBy: U.fin,
    });
    expect(row.reversedAt).not.toBeNull();
    expect(await billStatus(bill.billId)).toBe('partially_paid');
    expect(await requestStatus(req.requestId)).toBe('partially_paid');
    expect(await openOf(bill.openItemId)).toBe('600.00');
    expect(await postingEventsOf(second, 'finance.vendor_payment.reversed')).toHaveLength(1);
    expect(await auditActions(second)).toContain('payables.payout.reversed');
    await expectReconciled(bill);
  });
});

describe('balances', () => {
  it('I24 balances reconcile to bills and payouts', async () => {
    const { bill, req } = await payable();
    const recorder = payoutsAs(U.acct, 'accountant');
    const confirmer = payoutsAs(U.fin, 'finance');
    const part = await recorder.record(
      recordBody(req, '400.00', { proofDocumentIds: [await proof(req.requestId)] }),
      randomUUID(),
    );
    await confirmer.confirmCommand(part.id, { expectedVersion: 1 }, randomUUID());
    await expectReconciled(bill);
    const rest = await recorder.record(
      recordBody(req, '600.00', { proofDocumentIds: [await proof(req.requestId)] }),
      randomUUID(),
    );
    const confirmedRest = await confirmer.confirmCommand(
      rest.id,
      { expectedVersion: 1 },
      randomUUID(),
    );
    await expectReconciled(bill);
    await confirmer.reverseCommand(
      rest.id,
      { expectedVersion: confirmedRest.version, reason: 'Paid twice' },
      randomUUID(),
    );
    await expectReconciled(bill);
    expect(await openOf(bill.openItemId)).toBe('600.00');
  });
});

// ---------------------------------------------------------------------------------------- reject, withdraw, reverse

describe('reject, withdraw and reverse', () => {
  it('I16 reject needs a reason and frees the request line', async () => {
    const { req } = await payable();
    const recorder = payoutsAs(U.acct, 'accountant');
    const recorded = await recorder.record(recordBody(req, '600.00'), randomUUID());

    const rejected = await payoutsAs(U.fin, 'finance').reject(
      recorded.id,
      { expectedVersion: 1, reason: 'Wrong amount' },
      randomUUID(),
    );
    expect(rejected).toMatchObject({ status: 'rejected', rejectionReason: 'Wrong amount' });
    expect(await auditActions(recorded.id)).toContain('payables.payout.rejected');
    expect(await bellUsers(`payout:${recorded.id}:rejected`)).toEqual([U.acct]);

    // 400 would be left if the rejected 600 still held its claim; a new 600 records.
    const again = await recorder.record(recordBody(req, '600.00'), randomUUID());
    expect(again.status).toBe('recorded');
  });

  it('I17 only the recorder withdraws', async () => {
    const { req } = await payable();
    const recorded = await payoutsAs(U.acct, 'accountant').record(
      recordBody(req, '100.00'),
      randomUUID(),
    );

    const e = await httpErrorOf(
      payoutsAs(U.acct2, 'accountant').withdraw(recorded.id, { expectedVersion: 1 }, randomUUID()),
    );
    expect(e.getStatus()).toBe(403);
    expect(bodyOf(e).reason).toBe('not_recorder');

    const withdrawn = await payoutsAs(U.acct, 'accountant').withdraw(
      recorded.id,
      { expectedVersion: 1 },
      randomUUID(),
    );
    expect(withdrawn.status).toBe('withdrawn');
    expect(await auditActions(recorded.id)).toContain('payables.payout.withdrawn');
  });

  it('I19 only a confirmed payout can be reversed', async () => {
    const { req } = await payable();
    const recorded = await payoutsAs(U.acct, 'accountant').record(
      recordBody(req, '100.00'),
      randomUUID(),
    );
    const e = await httpErrorOf(
      payoutsAs(U.fin, 'finance').reverseCommand(
        recorded.id,
        { expectedVersion: 1, reason: 'Never paid' },
        randomUUID(),
      ),
    );
    expect(e.getStatus()).toBe(409);
    expect(codeOf(e)).toBe('invalid_transition');
    expect((await payoutRow(recorded.id)).status).toBe('recorded');
  });

  it('I32 a payout matched in an approved reconciliation cannot be reversed', async () => {
    const { req } = await payable();
    const recorded = await payoutsAs(U.acct, 'accountant').record(
      recordBody(req, '1000.00', { proofDocumentIds: [await proof(req.requestId)] }),
      randomUUID(),
    );
    const confirmed = await payoutsAs(U.fin, 'finance').confirmCommand(
      recorded.id,
      { expectedVersion: recorded.version },
      randomUUID(),
    );
    const reconciliationId = await matchPayoutInApprovedReconciliation(confirmed.id);

    await expect(
      payoutsAs(U.fin, 'finance').reverseCommand(
        confirmed.id,
        { expectedVersion: confirmed.version, reason: 'Bank returned the transfer' },
        randomUUID(),
      ),
    ).rejects.toMatchObject({
      status: 409,
      response: { code: 'PAYOUT_IN_RECONCILIATION' },
    });
    expect((await payoutRow(confirmed.id)).status).toBe('confirmed');

    await read((tx) =>
      tx
        .update(bankReconciliations)
        .set({
          status: 'in_progress',
          approvedAt: null,
          snapshot: null,
          reopenReason: 'Fixture reopened after approval',
          version: 2,
          updatedAt: now,
        })
        .where(eq(bankReconciliations.id, reconciliationId)),
    );
    const reversed = await payoutsAs(U.fin, 'finance').reverseCommand(
      confirmed.id,
      { expectedVersion: confirmed.version, reason: 'Bank returned the transfer' },
      randomUUID(),
    );
    expect(reversed.status).toBe('reversed');
  });
});

// ---------------------------------------------------------------------------------------- proofs, void, reads

describe('proofs, bill void and reads', () => {
  it('I20 proof is added only from this request and only while recorded', async () => {
    const { req } = await payable();
    const other = await payable();
    const recorder = payoutsAs(U.acct, 'accountant');
    const recorded = await recorder.record(recordBody(req, '400.00'), randomUUID());
    const own = await proof(req.requestId);

    const added = await recorder.addProof(recorded.id, { documentId: own }, randomUUID());
    expect(added.proofDocumentIds).toEqual([own]);
    expect(await auditActions(recorded.id)).toContain('payables.payout.proof_added');

    const foreign = await httpErrorOf(
      recorder.addProof(
        recorded.id,
        { documentId: await proof(other.req.requestId) },
        randomUUID(),
      ),
    );
    expect(foreign.getStatus()).toBe(422);
    expect(codeOf(foreign)).toBe('PAYOUT_PROOF_INVALID');

    await payoutsAs(U.fin, 'finance').confirmCommand(
      recorded.id,
      { expectedVersion: added.version },
      randomUUID(),
    );
    const late = await httpErrorOf(
      recorder.addProof(recorded.id, { documentId: await proof(req.requestId) }, randomUUID()),
    );
    expect(late.getStatus()).toBe(409);
    expect(codeOf(late)).toBe('invalid_transition');
  });

  it('I25 an ordinary proof links to one payout only', async () => {
    const { req } = await payable();
    const recorder = payoutsAs(U.acct, 'accountant');
    const p = await proof(req.requestId);
    const a = await recorder.record(
      recordBody(req, '400.00', { proofDocumentIds: [p] }),
      randomUUID(),
    );

    const b = await httpErrorOf(
      recorder.record(recordBody(req, '300.00', { proofDocumentIds: [p] }), randomUUID()),
    );
    expect(b.getStatus()).toBe(422);
    expect(codeOf(b)).toBe('PAYOUT_PROOF_INVALID');
    // The record rolled back: no payout B.
    expect((await payoutsOfRequest(req.requestId)).map((r) => r.id)).toEqual([a.id]);

    const again = await httpErrorOf(recorder.addProof(a.id, { documentId: p }, randomUUID()));
    expect(again.getStatus()).toBe(422);
    expect(codeOf(again)).toBe('PAYOUT_PROOF_INVALID');
    const links = await read((tx) =>
      tx.select().from(payoutProofs).where(eq(payoutProofs.documentId, p)),
    );
    expect(links).toHaveLength(1);
  });

  it('I21 bill void is still refused while a payout exists', async () => {
    const { bill, req } = await payable();
    const recorded = await payoutsAs(U.acct, 'accountant').record(
      recordBody(req, '400.00', { proofDocumentIds: [await proof(req.requestId)] }),
      randomUUID(),
    );
    const bills = billsAs(U.acct, 'accountant');

    const e1 = await httpErrorOf(
      bills.void(bill.billId, { reason: 'Entered twice' }, randomUUID()),
    );
    expect(e1.getStatus()).toBe(409);
    expect(codeOf(e1)).toBe('BILL_HAS_PAYMENT_REQUEST');

    await payoutsAs(U.fin, 'finance').confirmCommand(
      recorded.id,
      { expectedVersion: 1 },
      randomUUID(),
    );
    const e2 = await httpErrorOf(
      bills.void(bill.billId, { reason: 'Entered twice' }, randomUUID()),
    );
    expect(e2.getStatus()).toBe(409);
    expect(codeOf(e2)).toBe('invalid_transition');
    expect(await billStatus(bill.billId)).toBe('partially_paid');
  });

  it('I22 the list filters by status and refuses callers without either permission', async () => {
    const { req } = await payable();
    await payoutsAs(U.acct, 'accountant').record(recordBody(req, '100.00'), randomUUID());

    const { rows, total } = await payoutsAs(U.fin, 'finance').list({
      status: ['recorded'],
      limit: 100,
      offset: 0,
    });
    const { rows: counted } = await exec(
      A.scope,
      sql`SELECT count(*)::int AS n FROM app.payouts
          WHERE tenant_id = ${A.scope.tenantId} AND organization_id = ${A.scope.organizationId}
            AND status = 'recorded'`,
    );
    expect(total).toBe((counted[0] as { n: number }).n);
    expect(total).toBeGreaterThan(0);
    expect(rows).toHaveLength(Math.min(total, 100));
    expect(rows.every((r) => r.status === 'recorded')).toBe(true);

    const e = await httpErrorOf(
      payoutsAs(randomUUID(), 'sales').list({ status: ['recorded'], limit: 25, offset: 0 }),
    );
    expect(e.getStatus()).toBe(403);
    expect(codeOf(e)).toBe('forbidden');
  });
});

// ---------------------------------------------------------------------------------------- review findings

describe('exchange rates and proof files', () => {
  it('I26 a zero exchange rate is refused', async () => {
    const v = await vendor();
    const bill = await approvedBill(v);
    const usd = await createCompanyBankAccount(appPool, {
      ...A.scope,
      name: 'Dollar paying account',
      last4: 'USD9',
      currency: 'USD',
    });
    // Record checks the request, not its items' currency, so the NPR bill only gives the line something to pay.
    const req = await requestFor(v, [{ openItemId: bill.openItemId, amount: '1000.00' }], {
      currency: 'USD',
      bank: usd.id,
    });
    const service = payoutsAs(U.acct, 'accountant');
    const zeroRate = { fxRate: '0', fxSource: 'NRB', fxDate: '2026-11-19' };

    const e1 = await httpErrorOf(service.record(recordBody(req, '100.00', zeroRate), randomUUID()));
    expect(e1.getStatus()).toBe(422);
    expect(codeOf(e1)).toBe('PAYOUT_LINES_INVALID');
    expect(await payoutsOfRequest(req.requestId)).toHaveLength(0);

    const recorded = await service.record(recordBody(req, '100.00'), randomUUID());
    const e2 = await httpErrorOf(
      service.update(
        recorded.id,
        { expectedVersion: recorded.version, payout: recordBody(req, '100.00', zeroRate) },
        randomUUID(),
      ),
    );
    expect(e2.getStatus()).toBe(422);
    expect(codeOf(e2)).toBe('PAYOUT_LINES_INVALID');
    expect((await payoutRow(recorded.id)).fxRate).toBeNull();

    // A rate so small that 1.00 USD rounds to 0.00 NPR is refused too.
    const e3 = await httpErrorOf(
      service.record(
        recordBody(req, '1.00', { fxRate: '0.000001', fxSource: 'NRB', fxDate: '2026-11-19' }),
        randomUUID(),
      ),
    );
    expect(e3.getStatus()).toBe(422);
    expect(codeOf(e3)).toBe('PAYOUT_LINES_INVALID');
    expect(await payoutsOfRequest(req.requestId)).toHaveLength(1);
  });

  it('I28 a removed proof does not let a payout be confirmed', async () => {
    const { req } = await payable();
    const p = await proof(req.requestId);
    const recorded = await payoutsAs(U.acct, 'accountant').record(
      recordBody(req, '400.00', { proofDocumentIds: [p] }),
      randomUUID(),
    );
    await exec(A.scope, sql`UPDATE app.documents SET removed_at = now() WHERE id = ${p}`);

    const e = await httpErrorOf(
      payoutsAs(U.fin, 'finance').confirmCommand(recorded.id, { expectedVersion: 1 }, randomUUID()),
    );
    expect(e.getStatus()).toBe(409);
    expect(codeOf(e)).toBe('PAYOUT_PROOF_REQUIRED');
    expect((await payoutRow(recorded.id)).status).toBe('recorded');
  });

  it('I27 creating a proof file twice with one key returns the same document', async () => {
    const { req } = await payable();
    const service = payoutsAs(U.acct, 'accountant');
    const key = randomUUID();
    const body = {
      paymentRequestId: req.requestId,
      filename: 'slip.pdf',
      declaredMime: 'application/pdf',
      sizeBytes: 2048,
    };

    const first = await service.createProofFile(body, key);
    const replay = await service.createProofFile(body, key);

    expect(replay.documentId).toBe(first.documentId);
    expect(replay.versionId).toBe(first.versionId);
    expect(replay.uploadPath).toBe(
      `/v1/payouts/proof-files/${first.documentId}/versions/${first.versionId}/content`,
    );
    const { rows } = await exec(
      A.scope,
      sql`SELECT count(*)::int AS n FROM app.documents
          WHERE owner_type = 'payout' AND owner_id = ${req.requestId}`,
    );
    expect((rows[0] as { n: number }).n).toBe(1);
  });
});

describe('confirm guards', () => {
  it('I32 a proof removed while a confirm is in flight blocks the confirm', async () => {
    const { req } = await payable();
    const p = await proof(req.requestId);
    const recorded = await payoutsAs(U.acct, 'accountant').record(
      recordBody(req, '400.00', { proofDocumentIds: [p] }),
      randomUUID(),
    );

    // The removal path: a share lock on the request, then the document marked removed, left uncommitted.
    const holder = await appPool.connect();
    let confirming: Promise<HttpException> | undefined;
    try {
      await holder.query('BEGIN');
      const holderPid = (await holder.query<{ pid: number }>('SELECT pg_backend_pid() AS pid'))
        .rows[0]!.pid;
      await holder.query(
        `SELECT set_config('bos.tenant_id', $1, true), set_config('bos.organization_id', $2, true),
                set_config('bos.actor_kind', 'system', true), set_config('bos.actor_id', 'test', true),
                set_config('bos.correlation_id', 'test-corr', true)`,
        [A.scope.tenantId, A.scope.organizationId],
      );
      const locked = await holder.query(
        'SELECT id FROM app.payment_requests WHERE id = $1 FOR SHARE',
        [req.requestId],
      );
      expect(locked.rowCount).toBe(1);
      await holder.query('UPDATE app.documents SET removed_at = now() WHERE id = $1', [p]);

      confirming = httpErrorOf(
        payoutsAs(U.fin, 'finance').confirmCommand(
          recorded.id,
          { expectedVersion: 1 },
          randomUUID(),
        ),
      );
      // Wait until the confirm is blocked on a lock (same role, so its wait columns are visible).
      const deadline = Date.now() + 10_000;
      let waitEvent: string | undefined;
      while (waitEvent === undefined && Date.now() < deadline) {
        const { rows } = await appPool.query<{ wait_event: string }>(
          `SELECT wait_event FROM pg_stat_activity
           WHERE datname = current_database() AND wait_event_type = 'Lock' AND pid <> $1`,
          [holderPid],
        );
        waitEvent = rows[0]?.wait_event;
        if (waitEvent === undefined) await new Promise((r) => setTimeout(r, 25));
      }
      // The document update takes the tenant's audit-chain advisory lock, so the confirm waits there (wait_event
      // 'advisory') before it reaches the request lock; any lock wait is accepted, as the brief specifies.
      expect(waitEvent).toBeDefined();
      await holder.query('COMMIT');
    } catch (error) {
      await holder.query('ROLLBACK').catch(() => undefined);
      await confirming?.catch(() => undefined);
      throw error;
    } finally {
      holder.release();
    }

    const e = await confirming;
    expect(e.getStatus()).toBe(409);
    expect(codeOf(e)).toBe('PAYOUT_PROOF_REQUIRED');
    expect((await payoutRow(recorded.id)).status).toBe('recorded');
  });

  it('I33 a configured tiny rate is refused at confirm', async () => {
    const v = await vendor();
    const bill = await approvedBill(v);
    const usd = await createCompanyBankAccount(appPool, {
      ...A.scope,
      name: 'Dollar account I33',
      last4: 'USD3',
      currency: 'USD',
    });
    const req = await requestFor(v, [{ openItemId: bill.openItemId, amount: '1000.00' }], {
      currency: 'USD',
      bank: usd.id,
    });
    // The configured USD rate for the paid date (the row MoneyService.toNprSnapshot reads): 1.00 USD is 0.00 NPR.
    await exec(
      A.scope,
      sql`INSERT INTO app.fx_rates (tenant_id, currency, rate_npr, rate_date, source)
          VALUES (${A.scope.tenantId}, 'USD', 0.000001, ${PAID_ON}, 'manual')`,
    );
    const recorded = await payoutsAs(U.acct, 'accountant').record(
      recordBody(req, '1.00', { proofDocumentIds: [await proof(req.requestId)] }),
      randomUUID(),
    );
    expect(recorded.fxRate).toBeNull();

    const e = await httpErrorOf(
      payoutsAs(U.fin, 'finance').confirmCommand(recorded.id, { expectedVersion: 1 }, randomUUID()),
    );
    expect(e.getStatus()).toBe(422);
    expect(codeOf(e)).toBe('PAYOUT_LINES_INVALID');
    expect((await payoutRow(recorded.id)).status).toBe('recorded');
  });
});

// ---------------------------------------------------------------------------------------- R-89

/** A PaymentRequestsService for closeShort; approvals and the vendor bank check are never reached by it. */
function requestsAs(userId: string, role: RoleKey): PaymentRequestsService {
  const { caller } = callerFor(A.scope, userId, role);
  return new PaymentRequestsService(
    db,
    {} as never,
    new AuditService(db),
    {} as never,
    caller,
    () => now,
    ledger,
  );
}

const requestRow = async (id: string) =>
  (await read((tx) => tx.select().from(paymentRequests).where(eq(paymentRequests.id, id))))[0]!;

/**
 * A 100.00 bill; request A for all of it with a confirmed 40.00 payout, closed short (60.00 released). With
 * `competitor`, an approved, numbered request B for the released 60.00 on the same item (SQL fixture).
 */
async function closedShortWithPayout(competitor: boolean) {
  const v = await vendor();
  const bill = await approvedBill(v, A, '100.00');
  const reqA = await requestFor(v, [{ openItemId: bill.openItemId, amount: '100.00' }]);
  const recorded = await payoutsAs(U.acct, 'accountant').record(
    recordBody(reqA, '40.00', { proofDocumentIds: [await proof(reqA.requestId)] }),
    randomUUID(),
  );
  const confirmed = await payoutsAs(U.fin, 'finance').confirmCommand(
    recorded.id,
    { expectedVersion: 1 },
    randomUUID(),
  );
  expect(await requestStatus(reqA.requestId)).toBe('partially_paid');
  await requestsAs(U.fin, 'finance').closeShort(
    reqA.requestId,
    { expectedVersion: (await requestRow(reqA.requestId)).version, reason: 'Vendor discount' },
    randomUUID(),
  );
  expect(await requestRow(reqA.requestId)).toMatchObject({
    status: 'paid',
    closedShortAmount: '60.00',
  });
  const numberB = `PR-R89-${randomUUID().slice(0, 8)}`;
  const reqB = competitor
    ? await requestFor(v, [{ openItemId: bill.openItemId, amount: '60.00' }], { number: numberB })
    : undefined;
  return { v, bill, reqA, reqB, numberB, payout: confirmed };
}

describe('reversing a payout of a closed-short request (R-89)', () => {
  it('I29 reversing a payout of a closed-short request is refused while another request claims the released remainder', async () => {
    const { bill, reqA, numberB, payout } = await closedShortWithPayout(true);

    const e = await httpErrorOf(
      payoutsAs(U.fin, 'finance').reverseCommand(
        payout.id,
        { expectedVersion: payout.version, reason: 'Bank returned it' },
        randomUUID(),
      ),
    );
    expect(e.getStatus()).toBe(409);
    expect(codeOf(e)).toBe('PAYOUT_REVERSAL_OVERCLAIMS');
    const details = bodyOf(e).details as {
      requestNumbers?: string;
      openItemId?: string;
      restoredClaim?: string;
      openAmount?: string;
      freeAmount?: string;
    };
    expect(details.requestNumbers?.split(',').map((n) => n.trim())).toContain(numberB);
    expect(details.openItemId).toBe(bill.openItemId);
    expect(details.restoredClaim).toBe('100.00');
    // After the reversal the bill is fully open again, but B's 60.00 leaves only 40.00 for A.
    expect(details.openAmount).toBe('100.00');
    expect(details.freeAmount).toBe('40.00');
    // Nothing rolled forward.
    expect((await payoutRow(payout.id)).status).toBe('confirmed');
    expect(await requestRow(reqA.requestId)).toMatchObject({
      status: 'paid',
      closedShortAmount: '60.00',
    });
    expect(await openOf(bill.openItemId)).toBe('60.00');
  });

  it('I30 the same reversal succeeds once the competing request is cancelled', async () => {
    const { bill, reqA, reqB, payout } = await closedShortWithPayout(true);
    // B is approved, which the service no longer cancels: cancelled in SQL on the app connection.
    await exec(
      A.scope,
      sql`UPDATE app.payment_requests SET status = 'cancelled', cancel_reason = 'Raised in error'
          WHERE id = ${reqB!.requestId}`,
    );

    const reversed = await payoutsAs(U.fin, 'finance').reverseCommand(
      payout.id,
      { expectedVersion: payout.version, reason: 'Bank returned it' },
      randomUUID(),
    );
    expect(reversed.status).toBe('reversed');
    expect(await requestRow(reqA.requestId)).toMatchObject({
      status: 'approved',
      closedShortAmount: null,
      closedShortReason: null,
      closedShortBy: null,
      closedShortAt: null,
    });
    expect(await openOf(bill.openItemId)).toBe('100.00');
  });

  it('I31 a closed-short reversal with no competing claim succeeds', async () => {
    const { bill, reqA, payout } = await closedShortWithPayout(false);

    const reversed = await payoutsAs(U.fin, 'finance').reverseCommand(
      payout.id,
      { expectedVersion: payout.version, reason: 'Bank returned it' },
      randomUUID(),
    );
    expect(reversed.status).toBe('reversed');
    expect(await requestRow(reqA.requestId)).toMatchObject({
      status: 'approved',
      closedShortAmount: null,
      closedShortReason: null,
      closedShortBy: null,
      closedShortAt: null,
    });
    expect(await openOf(bill.openItemId)).toBe('100.00');
  });

  it('I34 a competing request that is already paid is still named', async () => {
    const { bill, reqA, reqB, numberB, payout } = await closedShortWithPayout(true);
    // B pays the released 60.00 in full through the real record and confirm.
    const paidB = await payoutsAs(U.acct, 'accountant').record(
      recordBody(reqB!, '60.00', { proofDocumentIds: [await proof(reqB!.requestId)] }),
      randomUUID(),
    );
    await payoutsAs(U.fin, 'finance').confirmCommand(
      paidB.id,
      { expectedVersion: 1 },
      randomUUID(),
    );
    expect(await requestStatus(reqB!.requestId)).toBe('paid');
    expect(await openOf(bill.openItemId)).toBe('0.00');

    const e = await httpErrorOf(
      payoutsAs(U.fin, 'finance').reverseCommand(
        payout.id,
        { expectedVersion: payout.version, reason: 'Bank returned it' },
        randomUUID(),
      ),
    );
    expect(e.getStatus()).toBe(409);
    expect(codeOf(e)).toBe('PAYOUT_REVERSAL_OVERCLAIMS');
    const details = bodyOf(e).details as {
      requestNumbers?: string;
      restoredClaim?: string;
      openAmount?: string;
      freeAmount?: string;
    };
    expect(details.requestNumbers?.split(',').map((n) => n.trim())).toContain(numberB);
    expect(details.restoredClaim).toBe('100.00');
    expect(details.openAmount).toBe('40.00');
    expect(details.freeAmount).toBe('40.00');
    expect((await payoutRow(payout.id)).status).toBe('confirmed');
    expect(await requestRow(reqA.requestId)).toMatchObject({
      status: 'paid',
      closedShortAmount: '60.00',
    });
  });

  it('I35 the refusal does not name a request closed short after paying only another bill', async () => {
    const { v, bill, numberB, payout } = await closedShortWithPayout(true);
    // C: a line on the same item X and a line on a second bill's item Y (SQL fixture, like B).
    const billY = await approvedBill(v, A, '50.00');
    const numberC = `PR-R89C-${randomUUID().slice(0, 8)}`;
    const reqC = await requestFor(
      v,
      [
        { openItemId: bill.openItemId, amount: '10.00' },
        { openItemId: billY.openItemId, amount: '50.00' },
      ],
      { number: numberC },
    );
    // C pays its Y line in full and nothing on X, then is closed short.
    const paidY = await payoutsAs(U.acct, 'accountant').record(
      recordBody(reqC, '50.00', {
        lines: [
          {
            sourceKind: 'payment_request_line',
            paymentRequestLineId: reqC.lineIds[1],
            amount: '50.00',
          },
        ],
        proofDocumentIds: [await proof(reqC.requestId)],
      }),
      randomUUID(),
    );
    await payoutsAs(U.fin, 'finance').confirmCommand(
      paidY.id,
      { expectedVersion: 1 },
      randomUUID(),
    );
    expect(await requestStatus(reqC.requestId)).toBe('partially_paid');
    await requestsAs(U.fin, 'finance').closeShort(
      reqC.requestId,
      { expectedVersion: (await requestRow(reqC.requestId)).version, reason: 'Rest not owed' },
      randomUUID(),
    );
    expect(await requestRow(reqC.requestId)).toMatchObject({
      status: 'paid',
      closedShortAmount: '10.00',
    });

    const e = await httpErrorOf(
      payoutsAs(U.fin, 'finance').reverseCommand(
        payout.id,
        { expectedVersion: payout.version, reason: 'Bank returned it' },
        randomUUID(),
      ),
    );
    expect(e.getStatus()).toBe(409);
    expect(codeOf(e)).toBe('PAYOUT_REVERSAL_OVERCLAIMS');
    const named = ((bodyOf(e).details as { requestNumbers?: string }).requestNumbers ?? '')
      .split(',')
      .map((n) => n.trim());
    expect(named).toContain(numberB);
    expect(named).not.toContain(numberC);
    expect((await payoutRow(payout.id)).status).toBe('confirmed');
  });

  it('I36 the proof of a confirmed part payment cannot be removed, but new proof can still be added for the rest', async () => {
    const v = await vendor();
    const bill = await approvedBill(v, A, '100.00');
    const req = await requestFor(v, [{ openItemId: bill.openItemId, amount: '100.00' }]);
    const p = await proof(req.requestId);
    const recorded = await payoutsAs(U.acct, 'accountant').record(
      recordBody(req, '40.00', { proofDocumentIds: [p] }),
      randomUUID(),
    );
    await payoutsAs(U.fin, 'finance').confirmCommand(
      recorded.id,
      { expectedVersion: 1 },
      randomUUID(),
    );
    expect(await requestStatus(req.requestId)).toBe('partially_paid');

    // The generic DELETE /v1/documents/:id path (DocumentsService.remove), as the accountant who uploads proofs.
    const { authz } = callerFor(A.scope, U.acct, 'accountant');
    const audit = new AuditService(db);
    const documents = new DocumentsService(
      db,
      { removeQuarantine: () => Promise.resolve() } as never,
      {} as never,
      {} as never,
      authz,
      audit,
    );
    documents.registerOwner(
      new PayoutDocumentOwnerPolicy(drizzlePayoutHeadLoader(db), drizzlePayoutProofFrozen(db)),
    );
    const who = {
      scope: A.scope,
      actor: { kind: 'user' as const, id: U.acct, correlationId: 'test-corr' },
    };
    const removedAt = async (documentId: string) => {
      const { rows } = await exec(
        A.scope,
        sql`SELECT removed_at FROM app.documents WHERE id = ${documentId}`,
      );
      return (rows[0] as { removed_at: Date | null }).removed_at;
    };

    const e = await httpErrorOf(documents.remove(p, { who }));
    expect(e.getStatus()).toBe(409);
    expect(await removedAt(p)).toBeNull();

    const fresh = await payoutsAs(U.acct, 'accountant').createProofFile(
      {
        paymentRequestId: req.requestId,
        filename: 'second-slip.pdf',
        declaredMime: 'application/pdf',
        sizeBytes: 2048,
      },
      randomUUID(),
    );
    expect(fresh.documentId).not.toBe(p);

    await documents.remove(fresh.documentId, { who });
    expect(await removedAt(fresh.documentId)).not.toBeNull();
  });
});

describe('closed period (P7 F05)', () => {
  async function closeMonthCovering(date: string) {
    const [y = 0, m = 0, d = 0] = date.split('-').map(Number);
    const fy = fiscalYearOf(new Date(Date.UTC(y, m - 1, d)));
    const range = bsYearRange(fy);
    const months = bsPeriodsOf(fy);
    await withTx(db, A.scope, systemActor('f05-payouts'), async (tx) => {
      await tx
        .insert(glBooks)
        .values({ ...A.scope, lateDatePolicy: 'refuse' })
        .onConflictDoUpdate({
          target: [glBooks.tenantId, glBooks.organizationId],
          set: { lateDatePolicy: 'refuse' },
        });
      const [year] = await tx
        .insert(fiscalYears)
        .values({ ...A.scope, label: fy, startDate: range.start, endDate: range.end })
        .returning({ id: fiscalYears.id });
      const closedAt = new Date();
      await tx.insert(fiscalPeriods).values(
        months.map((month) => ({
          ...A.scope,
          fiscalYearId: year!.id,
          periodNo: month.periodNo,
          bsYear: month.bsYear,
          bsMonth: month.bsMonth,
          name: month.name,
          startDate: month.start,
          endDate: month.end,
          ...(month.start <= date && date <= month.end
            ? {
                status: 'hard_closed' as const,
                softClosedAt: closedAt,
                softClosedBy: U.fin,
                hardClosedAt: closedAt,
                hardClosedBy: U.fin,
              }
            : { status: 'open' as const }),
        })),
      );
    });
  }

  async function clearPeriods() {
    await withTx(db, A.scope, systemActor('f05-payouts-clean'), async (tx) => {
      await tx.delete(fiscalPeriods).where(eq(fiscalPeriods.tenantId, A.scope.tenantId));
      await tx.delete(fiscalYears).where(eq(fiscalYears.tenantId, A.scope.tenantId));
    });
  }

  it('confirm is refused when paid_on is in a closed month and no number is used', async () => {
    try {
      const { req } = await payable();
      const recorded = await payoutsAs(U.acct, 'accountant').record(
        recordBody(req, '1000.00', {
          paidOn: PAID_ON,
          proofDocumentIds: [await proof(req.requestId)],
        }),
        randomUUID(),
      );
      await closeMonthCovering(PAID_ON);

      const err = await httpErrorOf(
        payoutsAs(U.fin, 'finance').confirmCommand(
          recorded.id,
          { expectedVersion: recorded.version },
          randomUUID(),
        ),
      );
      expect(err.getStatus()).toBe(409);
      expect(codeOf(err)).toBe('PERIOD_CLOSED');
      const row = await payoutRow(recorded.id);
      expect(row.status).toBe('recorded');
      expect(row.number).toBeNull();
    } finally {
      await clearPeriods();
    }
  });

  it("reverse is refused while today's month is closed", async () => {
    try {
      const { req } = await payable();
      const recorded = await payoutsAs(U.acct, 'accountant').record(
        recordBody(req, '1000.00', {
          paidOn: PAID_ON,
          proofDocumentIds: [await proof(req.requestId)],
        }),
        randomUUID(),
      );
      const confirmed = await payoutsAs(U.fin, 'finance').confirmCommand(
        recorded.id,
        { expectedVersion: recorded.version },
        randomUUID(),
      );
      await closeMonthCovering(kathmanduDay(new Date()));

      const err = await httpErrorOf(
        payoutsAs(U.fin, 'finance').reverseCommand(
          confirmed.id,
          { expectedVersion: confirmed.version, reason: 'After close' },
          randomUUID(),
        ),
      );
      expect(err.getStatus()).toBe(409);
      expect(codeOf(err)).toBe('PERIOD_CLOSED');
      expect((await payoutRow(confirmed.id)).status).toBe('confirmed');
    } finally {
      await clearPeriods();
    }
  });
});
